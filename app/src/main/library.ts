// The shared Library: <Reel Editor>/Library/{Raw takes,B-roll,Music,Images,Exports}.
import { constants, lstatSync, promises as fs, realpathSync } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import { BIN_FOLDERS, binDir, libraryDir, reelEditorRoot, type BinKey } from './paths'
import { mediaUrl } from './media-url'
import { isLocalAbsolutePath, isStrictlyInsideFolder } from './inside-folder'
import { checkedLocalStat, ensureLocalDirectory, localStat } from './local-files'
import type { DropResult, LibraryBin } from '../shared/api'
import type { RunEngine } from './engine'
import { logDuration } from './diagnostics'
import { readVisualCredit } from './visual-credits'

export const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.mts'])
export const AUDIO_EXT = new Set(['.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg'])
export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic'])

const LABELS: Record<BinKey, string> = {
  raw: 'Raw takes',
  broll: 'B-roll',
  music: 'Music',
  images: 'Images',
  exports: 'Finished videos'
}

export const isVideo = (p: string): boolean => typeof p === 'string' && VIDEO_EXT.has(extname(p).toLowerCase())

function matchingBin(name: string): BinKey | null {
  const ext = extname(name).toLowerCase()
  return VIDEO_EXT.has(ext) ? 'broll' : AUDIO_EXT.has(ext) ? 'music' : IMAGE_EXT.has(ext) ? 'images' : null
}

export async function listLibrary(): Promise<LibraryBin[]> {
  const out: LibraryBin[] = []
  // Finished videos first: "where did my video go?" is the question people bring here (grandma test).
  const keys = Object.keys(BIN_FOLDERS) as BinKey[]
  const order = ['exports' as BinKey, ...keys.filter((k) => k !== 'exports')]
  for (const key of order) {
    const dir = binDir(key)
    const files = []
    let names: string[] = []
    try {
      if (localStat(dir, reelEditorRoot())?.isDirectory()) names = await fs.readdir(dir)
    } catch {
      /* not created yet */
    }
    for (const name of names) {
      if (name.startsWith('.') || !matchingBin(name)) continue
      const p = join(dir, name)
      const st = localStat(p, dir)
      if (!st?.isFile()) continue
      const credit = (key === 'images' || key === 'broll') && /^(?:Commons|NASA|iNaturalist|Flickr) .+ - [a-f0-9]{8}\./.test(name)
        ? await readVisualCredit('Library/' + BIN_FOLDERS[key] + '/' + name) : undefined
      files.push({ name, path: p, url: mediaUrl(p, st.mtimeMs), size: st.size, modifiedAt: st.mtime.toISOString(), ...(credit ? { credit } : {}) })
    }
    files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    out.push({ key, label: LABELS[key], dir, files })
  }
  return out
}

export function binForFolder(dest: string): BinKey | null {
  if (!isLocalAbsolutePath(dest)) return null
  const parent = dirname(dest)
  for (const key of Object.keys(BIN_FOLDERS) as BinKey[]) {
    if (!relative(binDir(key), parent)) return key
  }
  return null
}

/** Next free name in a folder: "song.mp3", "song (2).mp3", ... */
export function uniqueDest(dir: string, name: string): string {
  if (!checkedLocalStat(dir)?.isDirectory() || !name || name === '.' || name === '..' || /[\\/]/.test(name) || !isLocalAbsolutePath(join(dir, name)))
    throw new Error('Invalid Library destination.')
  let dest = join(dir, name)
  const ext = extname(name)
  const stem = basename(name, ext)
  for (let i = 2; lstatSync(dest, { throwIfNoEntry: false }); i++) dest = join(dir, `${stem} (${i})${ext}`)
  return dest
}

/** Extension-only sorting, used if the engine's classify is unavailable. */
export async function classifyByExtension(files: string[]): Promise<DropResult[]> {
  const out: DropResult[] = []
  for (const file of files) {
    const name = typeof file === 'string' ? basename(file) : ''
    const bin = matchingBin(name)
    if (!bin) {
      out.push({ file, name, bin: null, dest: null, reason: 'This is not a video, song or picture, so I left it where it was.' })
      continue
    }
    const st = localStat(file)
    if (!st?.isFile()) {
      out.push({ file, name, bin: null, dest: null, reason: 'I could not open this file.' })
      continue
    }
    const folder = binDir(bin)
    await ensureLocalDirectory(folder, reelEditorRoot())
    for (;;) {
      const dest = uniqueDest(folder, name)
      try {
        await fs.copyFile(file, dest, constants.COPYFILE_EXCL)
        out.push({ file, name, bin, dest })
        break
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
    }
  }
  return out
}

/** Sorts dropped files into the Library with the engine's classifier; falls back to extensions. */
export async function addToLibrary(files: string[], runEngine: RunEngine, log: (s: string) => void): Promise<DropResult[]> {
  if (!files.length) return []
  // Folders and files that are already in the Library are not copied again.
  const lib = libraryDir()
  const todo: string[] = []
  const out: DropResult[] = []
  for (const f of files) {
    const name = typeof f === 'string' ? basename(f) : ''
    const st = localStat(f)
    if (!st) out.push({ file: f, name, bin: null, dest: null, reason: 'Choose a local file without links.' })
    else if (st.isDirectory()) out.push({ file: f, name, bin: null, dest: null, reason: 'This is a folder. Open it and drop the files inside.' })
    else if (!matchingBin(name)) out.push({ file: f, name, bin: null, dest: null, reason: 'This is not a supported video, song or picture.' })
    else if (isStrictlyInsideFolder(f, lib)) out.push({ file: f, name, bin: binForFolder(f), dest: f })
    else todo.push(f)
  }
  if (!todo.length) return out
  for (const key of Object.keys(BIN_FOLDERS) as BinKey[]) await ensureLocalDirectory(binDir(key), reelEditorRoot())
  try {
    const res: any = await logDuration(`[library] classify fileCount=${todo.length}`, log, () =>
      runEngine('classify', ['--root', reelEditorRoot(), ...todo])
    )
    const list: any[] = Array.isArray(res) ? res : Array.isArray(res?.files) ? res.files : []
    if (list.length !== todo.length) throw new Error(`classify returned ${list.length} results for ${todo.length} files`)
    if (!localStat(lib, reelEditorRoot())?.isDirectory()) throw new Error('Library moved')
    const canonical = realpathSync.native(lib)
    for (const [i, r] of list.entries()) {
      const file = todo[i]
      const path = typeof r?.dest === 'string' ? r.dest : ''
      // Python may return /private/var/... when the app was given /var/... on macOS.
      const original = isStrictlyInsideFolder(path, canonical) ? join(lib, relative(canonical, path)) : path
      const bin = binForFolder(original)
      const dest = bin && localStat(original, lib)?.isFile() ? original : null
      out.push({
        file,
        name: basename(file),
        bin: dest ? bin : null,
        dest,
        reason: dest ? undefined : String(r?.reason ?? r?.userMessage ?? 'I could not sort this file.')
      })
    }
    return out
  } catch {
    log('[library] engine unavailable, sorting by file type')
    return [...out, ...(await classifyByExtension(todo))]
  }
}
