// reel-media: streams files in the user's media folders, including single ranges for video seeking.
import { protocol } from 'electron'
import { constants, promises as fs } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { isStrictlyInsideFolder } from './inside-folder'
import { MEDIA_SCHEME, pathFromMediaUrl } from './media-url'

// Only passive media types used by Library. Never serve HTML, SVG, scripts or arbitrary project files.
const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mts': 'video/mp2t',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg'
}

export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
  ])
}

function localAbsolute(file: string): boolean {
  if (!isAbsolute(file) || /^[\\/]{2}/.test(file) || file.includes('\0')) return false
  return process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(file)
}

function mediaPath(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== `${MEDIA_SCHEME}:` || u.host !== 'f' || u.username || u.password || u.hash) return null
    const file = pathFromMediaUrl(url)
    if (!localAbsolute(file) || file.split(/[\\/]/).includes('..')) return null
    return resolve(file)
  } catch {
    return null
  }
}

// Check containment before touching the filesystem, then again on canonical paths. An allowed
// subfolder such as Projects cannot widen access by being a link out of the editor root.
async function resolveMedia(file: string, roots: string[], type: string): Promise<string | null> {
  const root = roots.filter(localAbsolute).map((r) => resolve(r))
    .filter((r) => isStrictlyInsideFolder(file, r)).sort((a, b) => a.length - b.length)[0]
  if (!root) return null
  if (process.platform === 'win32') {
    // Never follow a Windows link or junction to a network share, even during realpath().
    let p = root
    if ((await fs.lstat(p)).isSymbolicLink()) return null
    for (const part of relative(root, file).split(sep)) {
      p = join(p, part)
      if ((await fs.lstat(p)).isSymbolicLink()) return null
    }
  }
  const canonicalRoot = await fs.realpath(root)
  const target = await fs.realpath(file)
  if (!localAbsolute(target) || !isStrictlyInsideFolder(target, canonicalRoot)) return null
  return TYPES[extname(target).toLowerCase()] === type ? target : null
}

function parseRange(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match || !size || (!match[1] && !match[2])) return null
  const first = Number(match[1])
  const last = Number(match[2])
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null
  const start = match[1] ? first : Math.max(0, size - last)
  const end = match[1] && match[2] ? Math.min(last, size - 1) : size - 1
  return start <= end ? { start, end } : null
}

export function handleMediaProtocol(allowedRoots: () => string[]): void {
  protocol.handle(MEDIA_SCHEME, async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
    }
    const file = mediaPath(req.url)
    if (!file) return new Response(null, { status: 400 })
    const type = TYPES[extname(file).toLowerCase()]
    if (!type) return new Response(null, { status: 403 })

    let handle: fs.FileHandle | undefined
    try {
      const target = await resolveMedia(file, allowedRoots(), type)
      if (!target) return new Response(null, { status: 403 })
      const before = await fs.stat(target)
      if (!before.isFile()) return new Response(null, { status: 404 })
      handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const { size, dev, ino } = await handle.stat()
      if (dev !== before.dev || ino !== before.ino || await fs.realpath(target) !== target) {
        return new Response(null, { status: 403 })
      }
      const range = req.method === 'GET' ? req.headers.get('range') : null
      const bounds = range === null ? { start: 0, end: size - 1 } : parseRange(range, size)
      if (!bounds) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' } })
      }
      const { start, end } = bounds
      const headers = new Headers({
        'Content-Type': type,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'no-store'
      })
      if (range !== null) headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
      if (!size || req.method === 'HEAD') return new Response(null, { headers })
      // Keep the checked descriptor for the entire read and buffer only a few chunks ahead.
      const stream = handle.createReadStream({ start, end, autoClose: true })
      const body = Readable.toWeb(stream, { strategy: { highWaterMark: 2 } }) as ReadableStream
      const response = new Response(body, { status: range === null ? 200 : 206, headers })
      handle = undefined // The stream now owns and closes the file, including on cancellation.
      return response
    } catch {
      return new Response(null, { status: 404 })
    } finally {
      await handle?.close().catch(() => {})
    }
  })
}
