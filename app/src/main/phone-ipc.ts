// The main-process side of "Send to my phone": one share link at a time, only for a finished video
// inside Library/Exports, stopped when the panel closes, after 15 minutes, or on quit.
import { BrowserWindow, ShareMenu, shell, type IpcMainInvokeEvent } from 'electron'
import { basename, extname } from 'node:path'
import { checkedSharedFile, type SharedFile } from './shared-files'
import type { PhoneEvent, PhoneShare } from '../shared/api'
import { PHONE_WAIT_MS } from '../shared/phone-help'
import { lanAddresses, startShare, type LanAddress, type ShareServer } from './phone-share'

type Handle = (channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown) => void

export interface PhoneIpcDeps {
  handle: Handle
  /** Only the Library/Exports folder. */
  roots: () => string[]
  send: (channel: string, v: unknown) => void
  log: (line: string) => void
  test: boolean
}

const EMAIL_LIMIT = 20_000_000 // most mail services stop at 20-25 MB per message

// The pending operation is also the identity of the active link. A close or replacement
// invalidates it synchronously and waits for any in-progress listener to shut down.
let current: Promise<ShareServer> | null = null

function checkedVideo(p: unknown, roots: string[]): SharedFile {
  const file = checkedSharedFile(p, roots, '.mp4', true)
  if (!file) throw { code: 'NOT_FOUND', userMessage: 'I could not find that video. Export it again, then try once more.' }
  return file
}

function addresses(test: boolean): LanAddress[] {
  // Tests may pin the address (loopback in CI, where there is no Wi-Fi and no firewall to click).
  const pinned = test ? process.env.REELEDITOR_PHONE_HOST : undefined
  if (pinned) return [{ address: pinned, name: 'test', label: `Test network (${pinned})`, likely: true }]
  return lanAddresses()
}

export async function stopPhoneShare(): Promise<void> {
  const s = current
  current = null
  await s?.then(server => server.stop(), () => {})
}

export function registerPhoneIpc(d: PhoneIpcDeps): void {
  d.handle('phone:start', async (_e, video: unknown, caption: unknown, address?: unknown): Promise<PhoneShare> => {
    const closing = stopPhoneShare()
    let file: SharedFile
    try { file = checkedVideo(video, d.roots()) }
    catch (err) { await closing; throw err }
    const list = addresses(d.test)
    if (!list.length) {
      await closing
      throw {
        code: 'NO_NETWORK',
        userMessage: 'This computer is not on Wi-Fi or a home network right now. Connect it to the same Wi-Fi as your phone, then try again.'
      }
    }
    const pick = list.find((a) => a.address === address) ?? list[0]
    const cancelled = { code: 'CANCELLED', userMessage: 'This share link was closed.' }
    const pending: Promise<ShareServer> = closing.then(() => {
      if (current !== pending) throw cancelled
      return startShare({
        file: file.path, expected: file,
        caption: typeof caption === 'string' ? caption.slice(0, 5000) : '',
        title: basename(file.path, extname(file.path)),
        host: pick.address,
        onEvent: (ev: PhoneEvent) => {
          if (current !== pending) return
          if (ev.kind === 'stopped') current = null
          d.send('phone:event', ev)
        }
      })
    })
    current = pending
    let s: ShareServer
    try {
      s = await pending
    } catch (err) {
      if (current !== pending) throw cancelled
      current = null
      d.log(`[phone] could not start on ${pick.name}: ${(err as NodeJS.ErrnoException)?.code ?? 'error'}`)
      throw { code: 'PHONE_START', userMessage: 'I could not open a link on this network. Try a different network below, or use one of the other ways.' }
    }
    if (current !== pending) throw cancelled
    d.log(`[phone] link open on ${pick.name} for 15 minutes`) // no token, no file name
    const wait = Number(d.test ? process.env.REELEDITOR_PHONE_WAIT_MS : '') || PHONE_WAIT_MS
    return {
      url: s.url,
      address: pick.address,
      addresses: list.map(({ address: a, label, likely }) => ({ address: a, label, likely })),
      expiresAt: s.expiresAt,
      size: s.size,
      waitMs: wait
    }
  })

  d.handle('phone:stop', () => stopPhoneShare())

  d.handle('phone:emailSelf', async (_e, video: unknown) => {
    const file = checkedVideo(video, d.roots())
    const name = basename(file.path)
    const big = file.size > EMAIL_LIMIT
    const body = [
      'To get my video onto my phone:',
      '',
      `1. Attach the video "${name}" to this email (it is in the folder Reel Editor just opened: drag it in here).`,
      '2. Send this email to yourself.',
      '3. Open the email on your phone, tap the video, then Share > Save Video.',
      '',
      big ? 'Note: the video may be too big for email (most allow about 20 MB). If it will not send, use iCloud Drive or Google Drive.' : ''
    ].join('\n')
    const url = `mailto:?subject=${encodeURIComponent(`My video: ${basename(file.path, extname(file.path))}`)}&body=${encodeURIComponent(body)}`
    if (d.test) return
    await shell.openExternal(url)
    shell.showItemInFolder(file.path)
  })

  d.handle('phone:shareSheet', async (e, video: unknown) => {
    const file = checkedVideo(video, d.roots())
    if (d.test) return
    if (process.platform === 'darwin') {
      const win = BrowserWindow.fromWebContents(e.sender) ?? undefined
      new ShareMenu({ filePaths: [file.path] }).popup({ window: win })
    } else {
      shell.showItemInFolder(file.path)
    }
  })
}
