import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { nativeImage, protocol, type WebContents } from 'electron'
import { handleMediaProtocol } from '../src/main/media'
import { mediaUrl } from '../src/main/media-url'
import { startDragOut } from '../src/main/window'

vi.mock('electron', () => ({
  nativeImage: {
    createEmpty: vi.fn(() => ({ isEmpty: () => true })),
    createFromDataURL: vi.fn(() => ({ isEmpty: () => false })),
    createFromPath: vi.fn(() => ({ isEmpty: () => false }))
  },
  protocol: { handle: vi.fn() }
}))

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rs-path-call-sites-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.mocked(protocol.handle).mockReset()
  vi.mocked(nativeImage.createEmpty).mockReset()
  vi.mocked(nativeImage.createFromDataURL).mockReset()
  vi.mocked(nativeImage.createFromPath).mockReset()
})

describe('startDragOut path checks', () => {
  it('does not drag the Reel Editor root folder itself', () => {
    const root = join(tempDir(), 'Reel Editor')
    mkdirSync(root)
    const startDrag = vi.fn()
    const sender = { startDrag } as unknown as WebContents

    startDragOut(sender, root, [root])

    expect(startDrag).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform !== 'win32')('does not drag the root when its path uses different letter case on Windows', () => {
    const root = join(tempDir(), 'Reel Editor')
    mkdirSync(root)
    const startDrag = vi.fn()
    const sender = { startDrag } as unknown as WebContents

    startDragOut(sender, root.toLowerCase(), [root])

    expect(startDrag).not.toHaveBeenCalled()
  })

  it('does not drag a directory, a non-video file or a linked path', () => {
    const root = tempDir()
    const external = tempDir()
    writeFileSync(join(external, 'clip.mp4'), 'private')
    symlinkSync(external, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    writeFileSync(join(root, 'settings.json'), 'private')
    mkdirSync(join(root, 'folder.mp4'))
    const startDrag = vi.fn()
    for (const file of [join(root, 'linked', 'clip.mp4'), join(root, 'settings.json'), join(root, 'folder.mp4')]) {
      startDragOut({ startDrag } as unknown as WebContents, file, [root])
    }
    expect(startDrag).not.toHaveBeenCalled()
    expect(nativeImage.createFromPath).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')('ignores a linked drag cover without opening it', () => {
    const root = tempDir()
    const file = join(root, 'clip.mp4')
    const cover = join(tempDir(), 'cover.png')
    writeFileSync(file, 'clip')
    writeFileSync(cover, 'private')
    symlinkSync(cover, join(root, 'cover.png'))
    const startDrag = vi.fn()
    startDragOut({ startDrag } as unknown as WebContents, file, [root])
    expect(startDrag).toHaveBeenCalledOnce()
    expect(nativeImage.createFromPath).not.toHaveBeenCalled()
  })

  it('drags a real file inside the Reel Editor root', () => {
    const root = tempDir()
    const file = join(root, 'Projects', 'clip.mp4')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'clip')
    const startDrag = vi.fn()
    const sender = { startDrag } as unknown as WebContents

    startDragOut(sender, file, [root])

    expect(startDrag).toHaveBeenCalledTimes(1)
    expect(startDrag).toHaveBeenCalledWith(expect.objectContaining({ file: realpathSync.native(file) }))
  })
})

describe('media protocol path checks', () => {
  function mediaHandler(roots: () => string[]) {
    const handle = vi.mocked(protocol.handle)
    handleMediaProtocol(roots)
    const registration = handle.mock.calls[0]
    if (!registration) throw new Error('Media protocol handler was not registered')
    return registration[1]
  }

  it.skipIf(process.platform !== 'win32')('allows an existing file in the allowed root when its path uses different letter case on Windows', async () => {
    const root = join(tempDir(), 'Reel Editor')
    const file = join(root, 'Projects', 'clip.mp4')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'clip')
    const handler = mediaHandler(() => [root])

    const response = await handler({ method: 'GET', url: mediaUrl(file.toUpperCase()), headers: new Headers() } as Parameters<typeof handler>[0])

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('clip')
  })

  it('refuses a sibling folder whose name starts with the allowed root name', async () => {
    const root = join(tempDir(), 'Reel Editor')
    const sibling = `${root}Evil`
    const file = join(sibling, 'clip.mp4')
    mkdirSync(sibling)
    writeFileSync(file, 'clip')
    const handler = mediaHandler(() => [root])

    const response = await handler({ method: 'GET', url: mediaUrl(file), headers: new Headers() } as Parameters<typeof handler>[0])

    expect(response.status).toBe(403)
  })

  function fixture(data = '0123456789') {
    const root = tempDir()
    const file = join(root, 'a sample #7 É.MP4')
    writeFileSync(file, data)
    const handler = mediaHandler(() => [root])
    const request = (url = mediaUrl(file, 123), range?: string, method = 'GET') =>
      handler({ url, method, headers: new Headers(range === undefined ? {} : { range }) } as Request)
    return { root, file, request }
  }

  it('checks the scheme, authority, absolute local path and HTTP method', async () => {
    const { file, request } = fixture()
    const url = mediaUrl(file)
    for (const rejected of [
      url.replace('reel-media:', 'https:'), url.replace('://f/', '://other/'), url.replace('://f/', '://user@f/'),
      mediaUrl('relative.mp4'), mediaUrl('//server/share/clip.mp4'), mediaUrl('\\\\server\\share\\clip.mp4'),
      mediaUrl(file + '/../../../clip.mp4'), mediaUrl(file + '\0.mp4'), 'reel-media://f/%ZZ'
    ]) {
      expect((await request(rejected)).status).toBe(400)
    }
    const response = await request(url, undefined, 'POST')
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET, HEAD')
  })

  it('rejects active and non-media types, missing files and directories', async () => {
    const { root, request } = fixture()
    for (const name of ['index.html', 'logo.svg', 'script.js', 'state.json', 'note.txt', 'unknown']) {
      const file = join(root, name)
      writeFileSync(file, 'private')
      expect((await request(mediaUrl(file))).status).toBe(403)
    }
    const directory = join(root, 'folder.mov')
    mkdirSync(directory)
    expect((await request(mediaUrl(directory))).status).toBe(404)
    expect((await request(mediaUrl(join(root, 'missing.mov')))).status).toBe(404)
  })

  it('rejects linked project directories outside the root, even if Projects is listed as a root', async () => {
    const root = tempDir()
    const projects = join(root, 'Projects')
    const elsewhere = tempDir()
    writeFileSync(join(elsewhere, 'outside.mp4'), 'private')
    symlinkSync(elsewhere, projects, process.platform === 'win32' ? 'junction' : 'dir')
    const handler = mediaHandler(() => [projects, root])
    const response = await handler(new Request(mediaUrl(join(projects, 'outside.mp4'))))
    expect(response.status).toBe(403)
  })

  it.skipIf(process.platform === 'win32')('checks both location and type of symlink targets', async () => {
    const { root, request } = fixture()
    for (const target of [join(tempDir(), 'outside.png'), join(root, 'settings.json')]) {
      writeFileSync(target, 'private')
      const link = target.endsWith('.png') ? join(root, 'link.png') : join(root, 'settings.png')
      symlinkSync(target, link)
      expect((await request(mediaUrl(link))).status).toBe(403)
    }
  })

  it('streams only the requested media with a fixed MIME type and a body-free HEAD', async () => {
    const { request } = fixture()
    const response = await request()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('video/mp4')
    expect(response.headers.get('content-length')).toBe('10')
    expect(response.headers.get('accept-ranges')).toBe('bytes')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(await response.text()).toBe('0123456789')
    const head = await request(undefined, undefined, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('10')
    expect(head.body).toBeNull()
  })

  it.each([
    ['bytes=1-4', '1234', '1-4'], ['bytes=0-0', '0', '0-0'], ['bytes=7-', '789', '7-9'],
    ['bytes=-2', '89', '8-9'], ['bytes=9-40', '9', '9-9'], ['bytes=-100', '0123456789', '0-9']
  ])('supports seeking with %s', async (range, expected, bounds) => {
    const { request } = fixture()
    const response = await request(undefined, range)
    expect(response.status).toBe(206)
    expect(response.headers.get('content-length')).toBe(String(expected.length))
    expect(response.headers.get('content-range')).toBe(`bytes ${bounds}/10`)
    expect(await response.text()).toBe(expected)
  })

  it('returns 416 with the size for unsatisfiable, malformed, unsafe and multiple ranges', async () => {
    const { request } = fixture()
    for (const header of [
      'bytes=10-', 'bytes=4-2', 'bytes=-', 'bytes=-0', 'bytes=0-2,4-6', 'bytes=5-7extra',
      'foo=1-2', 'bytes=-9007199254740992', 'bytes=0-9007199254740992', 'bytes=9007199254740992-'
    ]) {
      const response = await request(undefined, header)
      expect(response.status, header).toBe(416)
      expect(response.headers.get('content-range')).toBe('bytes */10')
      expect(response.body).toBeNull()
    }
  })

  it('handles empty files and rejects all ranges against them', async () => {
    const { request } = fixture('')
    const empty = await request()
    expect(empty.status).toBe(200)
    expect(empty.headers.get('content-length')).toBe('0')
    expect(empty.body).toBeNull()
    const ranged = await request(undefined, 'bytes=0-')
    expect(ranged.status).toBe(416)
    expect(ranged.headers.get('content-range')).toBe('bytes */0')
  })
})
