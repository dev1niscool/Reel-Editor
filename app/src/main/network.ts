import { fileURLToPath } from 'node:url'
import { isStrictlyInsideFolder } from './inside-folder'
import { SITE_URL, CODEX_GUIDE } from '../shared/config'

// Only these exact destinations may be opened by links in the renderer. Stock and update links
// have separate, ID-based handlers in the main process. No URL comes from an AI response.
const links = new Set([
  'https://www.instagram.com/',
  'https://www.icloud.com/iclouddrive/',
  'https://drive.google.com/drive/my-drive',
  SITE_URL, CODEX_GUIDE
])
export const canOpen = (url: string) => links.has(url)

/** Applied to the main window's session. Optional online features use main-process requests. */
export function canLoad(raw: string, devServer?: string, rendererDir?: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol === 'file:') {
      if (url.hostname || decodeURIComponent(url.pathname).replaceAll('\\','/').startsWith('//')) return false
      return !rendererDir || isStrictlyInsideFolder(fileURLToPath(url), rendererDir)
    }
    if (['data:', 'blob:', 'reel-media:'].includes(url.protocol)) return true
    if (!devServer) return false
    if (url.protocol === 'ws:') url.protocol = 'http:'
    if (url.protocol === 'wss:') url.protocol = 'https:'
    const dev = new URL(devServer)
    return ['http:', 'https:'].includes(dev.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(dev.hostname) && url.origin === dev.origin
  } catch { return false }
}
