// Native sharing and drag-and-drop must never hand a network path, a link or a project
// sidecar to another app. Only pass the checked local path and the identity of that file.
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { isStrictlyInsideFolder } from './inside-folder'

export interface SharedFile {
  path: string
  dev: number
  ino: number
  size: number
}

function localPath(p: unknown): p is string {
  return typeof p === 'string' && isAbsolute(p) && !/^[\\/]{2}|[\0-\x1f]/.test(p) &&
    !p.split(/[\\/]/).includes('..') && (process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(p))
}

export function checkedSharedFile(
  input: unknown, roots: string[], extension: '.mp4' | '.png', directChild = false
): SharedFile | null {
  if (!localPath(input) || extname(input).toLowerCase() !== extension) return null
  const file = resolve(input)
  const root = roots.filter(localPath).find(r => isStrictlyInsideFolder(file, r))
  if (!root || (directChild && relative(root, dirname(file)))) return null
  try {
    // Check the Library and Exports folders too. On Windows, inspect each component
    // from the drive root so resolving a junction cannot initiate a network request.
    let folder = process.platform === 'win32' ? parse(root).root : dirname(root)
    if (!lstatSync(folder).isDirectory()) return null
    for (const part of relative(folder, dirname(file)).split(sep)) {
      folder = join(folder, part)
      if (!lstatSync(folder).isDirectory()) return null
    }
    const st = lstatSync(file)
    if (!st.isFile()) return null
    const target = realpathSync.native(file)
    if (!localPath(target) || extname(target).toLowerCase() !== extension) return null
    if (!isStrictlyInsideFolder(target, realpathSync.native(root))) return null
    return { path: target, dev: st.dev, ino: st.ino, size: st.size }
  } catch {
    return null
  }
}
