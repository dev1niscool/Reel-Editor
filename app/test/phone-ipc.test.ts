import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { registerPhoneIpc, stopPhoneShare } from '../src/main/phone-ipc'
import type { PhoneShare } from '../src/shared/api'

vi.mock('electron', () => ({ BrowserWindow: {}, ShareMenu: vi.fn(), shell: {} }))

const handlers = new Map<string, (...args: unknown[]) => unknown>()
let root: string
let folder: string
let video: string
const log = vi.fn()
const start = (file = video) => handlers.get('phone:start')!(file, 'A private caption') as Promise<PhoneShare>

beforeEach(() => {
  vi.stubEnv('REELEDITOR_PHONE_HOST', '127.0.0.1')
  root = mkdtempSync(join(tmpdir(), 'reel-phone-'))
  folder = join(root, 'Library', 'Exports')
  video = join(folder, 'My trip.mp4')
  mkdirSync(folder, { recursive: true })
  writeFileSync(video, 'export')
  registerPhoneIpc({
    handle: (key, action) => handlers.set(key, (...args) => action({} as IpcMainInvokeEvent, ...args)),
    roots: () => [folder], test: true, log, send: () => {}
  })
})

afterEach(async () => {
  await stopPhoneShare()
  handlers.clear()
  log.mockClear()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('phone sharing', () => {
  it('shares only one direct child of Exports and stops when the panel closes', async () => {
    const share = await start()
    const response = await fetch(share.url + 'video.mp4')
    expect(await response.text()).toBe('export')
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private caption|My trip|http:/)
    await handlers.get('phone:stop')!()
    await expect(fetch(share.url)).rejects.toThrow()
  })

  it('rejects raw footage, linked directories, non-video files and network paths for every sharing method', async () => {
    const raw = join(root, 'unpublished.mp4')
    const text = join(folder, 'caption.txt')
    const nested = join(folder, 'other')
    const directory = join(folder, 'folder.mp4')
    writeFileSync(raw, 'raw')
    writeFileSync(text, 'caption')
    mkdirSync(nested)
    mkdirSync(directory)
    writeFileSync(join(nested, 'other.mp4'), 'raw')
    const invalid = [raw, text, directory, join(nested, 'other.mp4'), 'relative.mp4', '//server/share/video.mp4', '\\\\server\\share\\video.mp4']
    for (const key of ['phone:start', 'phone:emailSelf', 'phone:shareSheet']) {
      for (const path of invalid) await expect(handlers.get(key)!(path)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    }
    const link = join(root, 'link')
    symlinkSync(folder, link, process.platform === 'win32' ? 'junction' : 'dir')
    folder = link
    await expect(start(join(folder, 'My trip.mp4'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it.skipIf(process.platform === 'win32')('rejects a linked MP4 even if the target is in Exports', async () => {
    const link = join(folder, 'linked.mp4')
    symlinkSync(video, link)
    await expect(start(link)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('cancels a start when the panel is closed while the file is opening', async () => {
    const opening = expect(start()).rejects.toMatchObject({ code: 'CANCELLED' })
    await Promise.resolve()
    await Promise.resolve()
    await handlers.get('phone:stop')!()
    await opening
  })

  it('does not leave the old link active when a replacement video is missing', async () => {
    const first = await start()
    await expect(start(join(folder, 'removed.mp4'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(fetch(first.url)).rejects.toThrow()
  })

  it('invalidates stale starts and revokes the old link before replacing it', async () => {
    const first = await start()
    const second = expect(start()).rejects.toMatchObject({ code: 'CANCELLED' })
    const third = await start()
    await second
    await expect(fetch(first.url)).rejects.toThrow()
    expect(await (await fetch(third.url + 'video.mp4')).text()).toBe('export')
  })
})
