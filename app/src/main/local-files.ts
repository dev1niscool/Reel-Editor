// Local project, attachment and library paths. Inspect each ancestor *before* following it.
// In particular a realpath() call alone may already access a Windows network junction.
import { lstatSync, promises as fs, realpathSync, type Stats } from 'node:fs'
import { join, parse, resolve, sep } from 'node:path'
import { isInsideFolder, isLocalAbsolutePath } from './inside-folder'

const unsafe = () => Object.assign(new Error('Choose a local file or folder without links.'), {
  code: 'UNSAFE_PATH', userMessage: 'Choose a local file or folder without links.'
})

/** Missing is distinct from unsafe. Writers must never treat a blocked destination as available. */
export function checkedLocalStat(input: unknown, root?: string): Stats | undefined {
  if (!isLocalAbsolutePath(input) || (root !== undefined && !isInsideFolder(input, root))) throw unsafe()
  const file = resolve(input)
  let path = parse(file).root
  for (const component of file.slice(path.length).split(sep)) {
    path = join(path, component)
    let st = lstatSync(path, { throwIfNoEntry: false })
    if (!st) return undefined
    // macOS maps /tmp, /var and /etc into /private. Permit only those exact system aliases.
    if (st.isSymbolicLink() && process.platform === 'darwin' && ['/tmp', '/var', '/etc'].includes(path)
        && realpathSync.native(path) === '/private' + path) st = lstatSync('/private' + path)
    if (path !== file) {
      if (!st.isDirectory()) throw unsafe()
      continue
    }
    if (!st.isFile() && !st.isDirectory()) throw unsafe()
    if (root !== undefined && !isInsideFolder(realpathSync.native(path), realpathSync.native(root))) throw unsafe()
    return st
  }
  throw unsafe()
}

/** Read-only queries can skip files which moved, are unreadable, or are outside the boundary. */
export function localStat(path: unknown, root?: string): Stats | null {
  try { return checkedLocalStat(path, root) ?? null } catch { return null }
}

/** Verify the existing prefix first, then recheck the result before writing into it. */
export async function ensureLocalDirectory(path: string, root?: string): Promise<void> {
  const before = checkedLocalStat(path, root)
  if (!before) await fs.mkdir(path, { recursive: true })
  if (!(before ?? checkedLocalStat(path, root))?.isDirectory()) throw unsafe()
}
