import { afterEach, beforeEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { initPaths, binDir } from '../src/main/paths'
import { detail, ensureRoot, projectDir, readProject, writeProject, listProjects } from '../src/main/store'
import { loadDemo, seedScores } from '../src/main/demo'
import { copyExport } from '../src/main/export'

let temp = ''
beforeEach(async () => {
  temp = await fs.mkdtemp(join(tmpdir(), 'reel-editor-sample-'))
  initPaths({ isPackaged: false, resourcesPath: '', documentsDir: temp, userDataDir: temp, appDir: resolve('.'), env: {} })
  await ensureRoot()
})
afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }) })

it('seeds the three scores without changing files people already own', async () => {
  const myFile = join(binDir('music'), 'Afterglow.mp3')
  await fs.writeFile(myFile, 'original')
  await seedScores()
  await seedScores()
  expect(await fs.readFile(myFile, 'utf8')).toBe('original')
  expect((await fs.readdir(binDir('music'))).sort()).toEqual(['Afterglow (Reel Editor).mp3', 'Afterglow.mp3', 'Night Drive.mp3', 'Paper Planes.mp3'])
  const {slug} = await loadDemo()
  const demo = await readProject(slug)
  expect(demo.music?.track).toBe('Library/Music/Afterglow (Reel Editor).mp3')
  expect(await fs.readFile(myFile, 'utf8')).toBe('original')
})
it('opens independent playable edits including a complete timed transcript, without AI or a model', async () => {
  const [{slug: a}, {slug: b}] = await Promise.all([loadDemo(), loadDemo()])
  const first = await detail(a)
  const second = await detail(b)
  expect(a).not.toBe(b)
  expect(first.project.id).not.toBe(second.project.id)
  expect(first.status).toBe('ready')
  expect(first.versions[0].n).toBe(1)
  expect(first.versions[0].words).toHaveLength(31)
  expect(first.words).toHaveLength(31)
  expect(first.keptIds).toHaveLength(31)
  expect(first.sourceVideo).toBeTruthy()
  expect(await listProjects()).toHaveLength(2)
  expect((await fs.stat(join(projectDir(a),'media','take01.mp4'))).size).toBeGreaterThan(100000)
})

it('resolves only valid local take URLs for the caption preview', async () => {
  const {slug} = await loadDemo()
  const project = await readProject(slug)
  const take = project.sources![0]
  await fs.writeFile(join(projectDir(slug), 'media', 'take02.mp4'), 'another video')
  project.sources = [
    take, {id:'s2',path:'media/take02.mp4'}, {id:'s3',path:'//network/video.mp4'},
    {id:'s4',path:'../media/take01.mp4'}, {id:'__proto__',path:take.path},
    {id:'s5',path:'https://example.invalid/video.mp4'}
  ]
  await writeProject(slug, project)
  const d = await detail(slug)
  expect(d.sourceVideos).toEqual({s1:d.sourceVideo, s2:expect.stringMatching(/^reel-media:.*take02\.mp4$/)})
})

it('exports current title, caption and hashtags without requiring a new render', async () => {
  const { slug } = await loadDemo()
  const { project, versions } = await detail(slug)
  const current = { ...project, title: 'Last light', post: { caption: 'A walk by the sea', hashtags: ['blue', '#hour'], keywords: [] } }
  const result = await copyExport(versions[0], current)
  expect(result.video).toContain('Last light - Version 1.mp4')
  expect(result.caption).toBe('A walk by the sea\n\n#blue #hour')
  expect(await fs.readFile(result.captionFile, 'utf8')).toBe(result.caption + '\n')
})

it('exports a coherent non-overwriting set using the selected older version’s saved title and post', async () => {
  const { slug } = await loadDemo()
  const original = await readProject(slug)
  const edited = { ...original, version: 2, title: 'New name', post: { caption: 'ignore this', hashtags: [], keywords: [] } }
  const version = (await detail(slug)).versions[0]
  const blocker = join(binDir('exports'), 'Chasing daylight - Version 1.srt')
  await fs.writeFile(blocker, 'earlier subtitles')
  const [first,second] = await Promise.all([copyExport(version, edited), copyExport(version, edited)])
  expect(first.video).not.toBe(second.video)
  expect(first.caption).toContain(original.post!.caption)
  expect(first.caption).not.toContain('ignore this')
  expect(first.srt).not.toBe(blocker)
  expect(await fs.readFile(blocker, 'utf8')).toBe('earlier subtitles')
  for (const result of [first,second]) {
    expect(result.video).toContain('Chasing daylight - Version 1')
    for (const f of [result.video, result.cover, result.captionFile, result.srt, result.vtt])
      expect((await fs.stat(f!)).isFile()).toBe(true)
    expect(await fs.readFile(result.vtt!, 'utf8')).toContain('WEBVTT')
    expect(await fs.readFile(result.srt!, 'utf8')).toContain('-->')
  }
})

it('will not copy a substituted file from outside the project', async () => {
  if (process.platform === 'win32') return
  const { slug } = await loadDemo()
  const { versions, project } = await detail(slug)
  const source = join(projectDir(slug), 'versions', 'v1', 'export.srt')
  await fs.unlink(source)
  await fs.symlink(join(temp, 'secret.srt'), source)
  await fs.writeFile(join(temp,'secret.srt'), 'private')
  await expect(copyExport(versions[0], project)).rejects.toBeTruthy()
  expect(await fs.readdir(binDir('exports'))).toEqual([])
})

it('rejects an existing link in place of Library/Exports without writing outside the editor', async () => {
  const { slug } = await loadDemo()
  const { versions, project } = await detail(slug)
  const other = join(temp, 'originals')
  const exports = binDir('exports')
  await fs.mkdir(other)
  await fs.rename(exports, join(temp, 'old-exports'))
  await fs.symlink(other, exports, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(copyExport(versions[0], project)).rejects.toMatchObject({ code: 'UNSAFE_PATH' })
  expect(await fs.readdir(other)).toEqual([])
})

it('checks the selected version and export filename before writing', async () => {
  const { slug } = await loadDemo()
  const { versions, project } = await detail(slug)
  const v = versions[0]
  for (const invalid of [
    { ...v, n: 2 },
    { ...v, n: NaN },
    { ...v, videoPath: '//server/share/export.mp4' },
    { ...v, videoPath: join(projectDir(slug), 'media', 'take01.mp4') },
  ]) await expect(copyExport(invalid, project)).rejects.toThrow('Invalid version')
  expect(await fs.readdir(binDir('exports'))).toEqual([])
})
