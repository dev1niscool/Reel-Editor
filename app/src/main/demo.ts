import { constants, promises as fs } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { scoreHashes, scoreNames, type ScoreName } from '@reeleditor/ai'
import { dirname, join } from 'node:path'
import { binDir, demoEditDir, reelEditorRoot, sampleDir } from './paths'
import { checkedLocalStat, ensureLocalDirectory, localStat } from './local-files'
import { addChat, ensureRoot, projectDir, uniqueSlug, updateAppState, writeJson, writeProject } from './store'
import type { ProjectJson } from '../shared/api'

const scores = [
  ['afterglow', 'Afterglow'],
  ['paper-planes', 'Paper Planes'],
  ['night-drive', 'Night Drive']
] as const

/** The music library belongs to the creator, including any colliding file names. */
export async function seedScores() {
  const music = binDir('music')
  await ensureLocalDirectory(music, reelEditorRoot())
  const installed = new Map<ScoreName,string>()
  for (const [asset, title] of scores) {
    const source = join(sampleDir(), 'music', asset + '.mp3')
    const bundled = checkedLocalStat(source)
    if (!bundled?.isFile() || bundled.size > 1024 * 1024) throw new Error('The bundled score is missing.')
    for (const name of scoreNames(title)) {
      const dest = join(music, name)
      try {
        await copySample(source, dest)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
      const stat = localStat(dest, music)
      if (!stat?.isFile() || stat.size !== bundled.size) continue
      if (createHash('sha256').update(await fs.readFile(dest)).digest('hex') !== scoreHashes[title]) continue
      installed.set(title,'Library/Music/'+name)
      break
    }
  }
  return installed
}

async function copySample(source: string, dest: string): Promise<void> {
  if (!checkedLocalStat(source)?.isFile()) throw new Error('The bundled sample is missing.')
  if (!checkedLocalStat(dirname(dest), reelEditorRoot())?.isDirectory()) throw new Error('Invalid sample destination.')
  await fs.copyFile(source, dest, constants.COPYFILE_EXCL)
}

/** Reserve a unique folder atomically. Two simultaneous imports must never share files. */
export async function newProjectFolder(title: string) {
  await ensureRoot()
  for (;;) {
    const slug = await uniqueSlug(title)
    try {
      await fs.mkdir(projectDir(slug))
      return slug
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
}

/** An ordinary versioned project, with access to all edit controls even on an offline first launch. */
export async function loadDemo() {
  const source = demoEditDir()
  const metadata = join(source, 'project.json')
  if (!checkedLocalStat(metadata, source)?.isFile()) throw new Error('The bundled demo is missing.')
  const project: ProjectJson = JSON.parse(await fs.readFile(metadata, 'utf8'))
  const slug = await newProjectFolder(project.title)
  const dir = projectDir(slug)
  const created = checkedLocalStat(dir, reelEditorRoot())
  try {
    const installed = await seedScores()
    if (project.music?.track === 'Library/Music/Afterglow.mp3') {
      // The bundled V1 contains this music. Future renders must use the same track.
      const track = installed.get('Afterglow')
      if (!track) throw new Error('Make room for the bundled Afterglow score in Library/Music to open the demo.')
      project.music.track = track
    }
    const version = join(dir, 'versions', 'v1')
    await fs.mkdir(join(dir, 'versions'))
    await fs.mkdir(version)
    for (const name of ['work','media']) await fs.mkdir(join(dir, name))
    for (const name of ['cover.png','export.mp4','export.srt','export.vtt','timeline.json'])
      await copySample(join(source, name), join(version, name))
    await copySample(join(sampleDir(), 'demo.mp4'), join(dir, 'media', 'take01.mp4'))
    await copySample(join(sampleDir(), 'demo-words.json'), join(dir, 'work', 'transcript.json'))
    Object.assign(project, {slug, id:randomUUID(), version:1, createdAt:new Date().toISOString()})
    await writeProject(slug, project)
    await writeJson(join(version, 'project.json'), project)
    await updateAppState(slug, (s) => { s.title = project.title; s.status = 'ready' })
    await addChat(slug, 'editor', 'This is your copy of Chasing daylight. Try “Make the captions yellow” or cut a sentence in the transcript. You can always play the original version.', 1)
    return { slug }
  } catch (err) {
    const current = localStat(dir, reelEditorRoot())
    if (current && created && current.dev === created.dev && current.ino === created.ino)
      await fs.rm(dir, { recursive: true, force: true })
    throw err
  }
}
