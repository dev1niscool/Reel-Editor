import { constants, promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { binDir, projectsDir, reelEditorRoot } from './paths'
import { isLocalAbsolutePath, isStrictlyInsideFolder } from './inside-folder'
import { checkedLocalStat, ensureLocalDirectory } from './local-files'
import type { ExportResult, ProjectJson, VersionInfo } from '../shared/api'

function safeFileName(s: unknown): string {
  const t = (typeof s === 'string' ? s : '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '')
  // Keep room for suffixes on filesystems with a 255-byte name limit.
  let out = ''
  for (const ch of t) {
    if (Buffer.byteLength(out + ch) > 180) break
    out += ch
  }
  return out || 'My video'
}

export async function copyExport(v: VersionInfo, current: ProjectJson): Promise<ExportResult> {
  if (!Number.isSafeInteger(v.n) || v.n < 1 || !isLocalAbsolutePath(v.videoPath) || basename(v.videoPath) !== 'export.mp4')
    throw new Error('Invalid version file.')
  const dir = dirname(v.videoPath)
  const folder = binDir('exports')
  const files = ['export.mp4','project.json','cover.png','export.srt','export.vtt']
  const available = new Set<string>()
  const root = projectsDir()
  if (!isStrictlyInsideFolder(dir, root) || basename(dir) !== 'v' + v.n || basename(dirname(dir)) !== 'versions'
    || !checkedLocalStat(dir, root)?.isDirectory()) throw new Error('Invalid version folder.')
  for (const name of files) {
    const info = checkedLocalStat(join(dir, name), dir)
    if (!info && name !== 'export.mp4') continue
    if (!info?.isFile()) throw new Error('Invalid export file.')
    available.add(name)
  }
  // The current title and post can be edited without re-rendering the movie.
  // Older versions retain the metadata captured at the time they were rendered.
  const project: ProjectJson = v.n !== current.version && available.has('project.json')
    ? JSON.parse(await fs.readFile(join(dir, 'project.json'), 'utf8')) : current
  const tags = (Array.isArray(project.post?.hashtags) ? project.post.hashtags : [])
    .map(h => String(h).trim()).filter(Boolean).map(h => h.startsWith('#') ? h : '#' + h).join(' ')
  const caption = [project.post?.caption ?? '', tags].filter(Boolean).join('\n\n')
  const name = safeFileName(project.title || current.title) + ' - Version ' + v.n
  await ensureLocalDirectory(folder, reelEditorRoot())
  // Create every file exclusively. Roll back only files this attempt actually created.
  for (let count = 1; count < 10000; ++count) {
    const stem = join(folder, count === 1 ? name : name + ' (' + count + ')')
    const created: string[] = []
    try {
      const copy = async (file: string, suffix: string) => {
        if (!available.has(file)) return null
        const target = stem + suffix
        await fs.copyFile(join(dir, file), target, constants.COPYFILE_EXCL)
        created.push(target)
        return target
      }
      const captionFile = stem + ' caption.txt'
      // The small text file reserves a name before any expensive media copies.
      const handle = await fs.open(captionFile, 'wx')
      created.push(captionFile)
      try { await handle.writeFile(caption + '\n') }
      finally { await handle.close() }
      const srt = await copy('export.srt', '.srt')
      const vtt = await copy('export.vtt', '.vtt')
      const cover = await copy('cover.png', ' cover.png')
      const video = (await copy('export.mp4', '.mp4'))!
      return { folder, video, cover, caption, captionFile, srt, vtt }
    } catch (err) {
      await Promise.allSettled(created.map(file => fs.unlink(file)))
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
  throw {code:'EXPORT_EXISTS', userMessage:'Please rename the video before exporting another copy.'}
}
