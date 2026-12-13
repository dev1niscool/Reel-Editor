import { posix, win32 } from 'node:path'

/** Check untrusted input before resolve(), stat(), realpath() or any other filesystem operation.
 * A Windows UNC path, device name or drive-relative string must never trigger a network lookup. */
export function isLocalAbsolutePath(value: unknown, platform: NodeJS.Platform = process.platform): value is string {
  if (typeof value !== 'string' || /^[\\/]{2}|[\0-\x1f]/.test(value)) return false
  const parts = value.split(/[\\/]/)
  if (parts.includes('..')) return false
  if (platform !== 'win32') return posix.isAbsolute(value)
  if (!/^[a-z]:[\\/][^:]*$/i.test(value)) return false
  return !parts.slice(1).some(part =>
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?: *\.| *$)/i.test(part) ||
    /[<>"|?*]|[. ]$/.test(part) && part !== '.')
}

/**
 * Whether `file` is `root` itself or somewhere inside it. On Windows the comparison ignores letter case, as NTFS
 * does: `C:\Users\Zoë\Documents` and `c:\users\zoë\documents` are the same folder, and different Windows APIs (a
 * typed folder, a file dialog, app.getPath) can return the same path in different case. Lower-casing is close to
 * NTFS's own upper-case table but not identical for a few rare characters; the roots are fixed app folders.
 */
export function isInsideFolder(file: string, root: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!isLocalAbsolutePath(file, platform) || !isLocalAbsolutePath(root, platform)) return false
  const windows = platform === 'win32'
  const p = windows ? win32 : posix
  const fold = (s: string): string => (windows ? s.toLowerCase() : s)
  const f = fold(p.resolve(file))
  const r = fold(p.resolve(root))
  return f === r || f.startsWith(r.endsWith(p.sep) ? r : r + p.sep)
}

/** Whether `file` is somewhere inside `root`, never `root` itself, with the same Windows case rule. */
export function isStrictlyInsideFolder(file: string, root: string, platform: NodeJS.Platform = process.platform): boolean {
  return isInsideFolder(file, root, platform) && !isInsideFolder(root, file, platform)
}
