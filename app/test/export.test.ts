import { afterEach, beforeEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ProjectJson, VersionInfo, VisualCredit } from '../src/shared/api'
import { copyExport } from '../src/main/export'
import { binDir, initPaths, projectsDir, reelEditorRoot } from '../src/main/paths'
import { ensureRoot } from '../src/main/store'
import { readVisualCredit } from '../src/main/visual-credits'

const image = 'Library/Images/Commons Aurora - aabbccdd.jpg'
const clip = 'Library/B-roll/Commons Ocean - 00aa00bb.mp4'
const commons: VisualCredit = {
  provider: 'Wikimedia Commons', title: 'Aurora', author: 'Alex Sky',
  source: 'https://commons.wikimedia.org/wiki/File:Aurora_borealis.jpg',
  license: 'CC0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/'
}
const nasa: VisualCredit = {
  provider: 'NASA', title: 'Moon rise', author: 'NASA / Jane Doe',
  source: 'https://images.nasa.gov/details/ISS-011_01', license: 'NASA Media Usage Guidelines',
  licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/'
}
const nature: VisualCredit = {
  provider: 'iNaturalist', title: 'Coral', author: 'Rae Blue', license: 'CC BY-NC 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/', source: 'https://www.inaturalist.org/photos/345'
}
const flickr: VisualCredit = {
  provider: 'Flickr', title: 'Coast', author: 'Jo Hill', license: 'CC BY-SA 2.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0/', source: 'https://www.flickr.com/photos/1234@N01/12/'
}

let temp: string
let dir: string
let version: VersionInfo

beforeEach(async () => {
  temp = await fs.mkdtemp(join(tmpdir(), 'Reel export '))
  initPaths({ isPackaged: false, resourcesPath: '', documentsDir: temp, userDataDir: temp, appDir: temp, env: {} })
  await ensureRoot()
  dir = join(projectsDir(), 'travel', 'versions', 'v1')
  await fs.mkdir(dir, { recursive: true })
  version = { n: 1, video: '', videoPath: join(dir, 'export.mp4'), draft: false, cover: null, createdAt: '' }
  await fs.writeFile(version.videoPath, 'movie')
})
afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }) })

function project(...refs: (string | null)[]): ProjectJson {
  return {
    id: 'travel', schemaVersion: 1, slug: 'travel', title: 'Trip', version: 1, createdAt: '', updatedAt: '',
    post: { caption: 'Heading south', hashtags: ['travel'], keywords: [] },
    broll: refs.map((asset, i) => ({
      id: 'b' + i, anchor: { from: 'w1', to: 'w2' }, treatment: 'full-screen', asset
    }))
  }
}

async function put(asset: string, credit: VisualCredit) {
  const media = join(reelEditorRoot(), asset)
  const sidecar = join(dirname(media), '.' + basename(media) + '.credits.json')
  await fs.writeFile(media, 'media')
  await fs.writeFile(sidecar, JSON.stringify(credit))
  return { media, sidecar }
}

it('uses rendered visuals with the current editable caption, ordered and deduplicated by source', async () => {
  const copy = 'Library/Images/Copy.jpg'
  const ocean = { ...commons, title: 'Ocean', source: 'https://commons.wikimedia.org/wiki/File:Ocean.webm' }
  await put(image, commons)
  await put(copy, commons)
  await put(clip, ocean)
  const saved = project(clip, image, clip, copy, null)
  await fs.writeFile(join(dir, 'project.json'), JSON.stringify(saved))
  const edited = { ...project(), title: 'After sunset', post: { caption: 'New post', hashtags: ['#light'], keywords: [] } }
  const result = await copyExport(version, edited)
  expect(result.creditsFile).toBe(join(result.folder, 'After sunset - Version 1 credits.txt'))
  const text = await fs.readFile(result.creditsFile!, 'utf8')
  for (const credit of [commons, ocean]) {
    for (const value of Object.values(credit)) expect(text).toContain(value)
    expect(text.split(credit.source)).toHaveLength(2)
  }
  expect(text.indexOf(ocean.source)).toBeLessThan(text.indexOf(commons.source))
  expect(text).not.toContain('Library/')
  expect(result.caption).toBe('New post\n\n#light')
  expect(await fs.readFile(result.captionFile, 'utf8')).toBe(result.caption + '\n')
})

it('credits only the chosen older render and never borrows new assets for a missing snapshot', async () => {
  const next = 'Library/Images/NASA Moon - 0011aabb.jpg'
  await put(next, nasa)
  const { media } = await put(image, nature)
  const saved = project(image)
  const current = { ...project(next), version: 2, title: 'Next' }
  await fs.writeFile(join(dir, 'project.json'), JSON.stringify(saved))
  // Moving the original photo does not remove it from the old MP4.
  await fs.unlink(media)
  const result = await copyExport(version, current)
  const text = await fs.readFile(result.creditsFile!, 'utf8')
  for (const value of Object.values(nature)) expect(text).toContain(value)
  expect(text).not.toContain(nasa.source)
  await fs.unlink(join(dir, 'project.json'))
  expect(await copyExport(version, current)).not.toHaveProperty('creditsFile')
})

it('preserves the exact export set and caption for local, removed, damaged or uncredited visuals', async () => {
  await put(image, commons)
  await fs.writeFile(join(dir, 'project.json'), JSON.stringify(project(null, 'work/assets/photo.png')))
  const result = await copyExport(version, project(image))
  expect(result).not.toHaveProperty('creditsFile')
  expect(result.caption).toBe('Heading south\n\n#travel')
  expect((await fs.readdir(result.folder)).sort()).toEqual(['Trip - Version 1 caption.txt', 'Trip - Version 1.mp4'])
  await fs.writeFile(join(dir, 'project.json'), '{')
  expect(await copyExport(version, project(image))).not.toHaveProperty('creditsFile')
})

it('does not overwrite a credits file or leave partial files when another export wins a name', async () => {
  await put(image, flickr)
  const folder = binDir('exports')
  const previous = join(folder, 'Trip - Version 1 credits.txt')
  const occupied = join(folder, 'Trip - Version 1 (2).mp4')
  await fs.writeFile(previous, 'keep')
  await fs.writeFile(occupied, 'existing')
  const outputs = await Promise.all([copyExport(version, project(image)), copyExport(version, project(image))])
  expect(outputs[0].video).not.toBe(outputs[1].video)
  for (const output of outputs) {
    expect(output.creditsFile).toBe(output.video.replace(/\.mp4$/, ' credits.txt'))
    expect(await fs.readFile(output.creditsFile!, 'utf8')).toContain(flickr.source)
  }
  expect(await fs.readFile(previous, 'utf8')).toBe('keep')
  expect(await fs.readFile(occupied, 'utf8')).toBe('existing')
  expect(await fs.readdir(folder)).toHaveLength(8)
})

it('passes through only reviewed source and license fields, with single-line plain labels', async () => {
  for (const valid of [commons, nasa, nature, flickr,
    { ...flickr, license: 'Public Domain', licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/' },
    { ...flickr, license: 'CC BY-NC-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' }
  ]) {
    await put(image, valid)
    expect(await readVisualCredit(image.replaceAll('/', '\\'))).toEqual(valid)
  }
  const { sidecar } = await put(image, commons)
  await fs.writeFile(sidecar, JSON.stringify({ ...commons, title: 'Aurora\n\u202e sky',
    author: '<a href="https://example.invalid/">Alex</a>   Sky', extra: 'private' }))
  expect(await readVisualCredit(image)).toEqual({ ...commons, title: 'Aurora sky' })
})

it('ignores corrupt, oversized, forged and off-site records while still exporting other credits', async () => {
  const { sidecar } = await put(image, commons)
  await put(clip, { ...commons, title: 'Ocean', source: 'https://commons.wikimedia.org/wiki/File:Ocean.webm' })
  const invalid = [
    '{', 'null', '[]', ' '.repeat(16385) + JSON.stringify(commons), Buffer.from([0xff, 0xff]),
    ...[
      { provider: 'Other' }, { author: 2 }, { title: 'visit https://example.invalid/' },
      { title: 'bad\u2028javascript:action' }, { license: 'CC BY 4.0' },
      { source: 'https://commons.wikimedia.org@example.invalid/wiki/File:A.png' },
      { source: commons.source + '%0D%0Ainjected' }, { source: commons.source + '%2F..%2Fredirect' },
      { source: commons.source + '?token=private' }, { source: 'http://commons.wikimedia.org/wiki/File:A.jpg' },
      { licenseUrl: 'https://creativecommons.org.example.invalid/publicdomain/zero/1.0/' },
      { ...nasa, source: 'https://images.nasa.gov/details/../../x' },
      { ...flickr, source: 'https://www.flickr.com/photos/bad/2/?next=elsewhere' },
      { ...nature, source: 'https://www.inaturalist.org/photos/x' },
      { ...nature, licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' }
    ].map(fields => JSON.stringify({ ...commons, ...fields }))
  ]
  for (const data of invalid) {
    await fs.writeFile(sidecar, data)
    expect(await readVisualCredit(image)).toBeUndefined()
  }
  const result = await copyExport(version, project(image, clip))
  const text = await fs.readFile(result.creditsFile!, 'utf8')
  expect(text).toContain('Ocean.webm')
  expect(text).not.toContain(nature.source)
})

it('only looks beside direct visual library assets, never inside music, attachments or linked directories', async () => {
  const elsewhere = 'Library/Music/Outside.jpg'
  const { media, sidecar } = await put(elsewhere, commons)
  for (const ref of [elsewhere, media, 'Library/Images/../Music/Outside.jpg', 'Library/Images/nested/Outside.jpg',
    'Library/Images/.hidden.jpg', 'work/assets/Outside.jpg', '\\\\server\\share\\Outside.jpg', 'file://' + media]) {
    expect(await readVisualCredit(ref)).toBeUndefined()
  }
  await fs.rename(binDir('images'), join(temp, 'old-images'))
  await fs.symlink(binDir('music'), binDir('images'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(await readVisualCredit('Library/Images/Outside.jpg')).toBeUndefined()
  const other = await put(clip, commons)
  await fs.unlink(other.sidecar)
  await fs.link(sidecar, other.sidecar)
  expect(await readVisualCredit(clip)).toBeUndefined()
  if (process.platform !== 'win32') {
    await fs.unlink(other.sidecar)
    await fs.symlink(sidecar, other.sidecar)
    expect(await readVisualCredit(clip)).toBeUndefined()
    await fs.unlink(other.sidecar)
    await fs.writeFile(other.sidecar, JSON.stringify(commons))
    await fs.unlink(other.media)
    await fs.symlink(media, other.media)
    expect(await readVisualCredit(clip)).toBeUndefined()
  }
})
