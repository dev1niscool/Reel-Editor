import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setupPaths } from './helpers'
import { binDir, libraryDir, projectsDir } from '../src/main/paths'
import { checkedLocalStat, ensureLocalDirectory, localStat } from '../src/main/local-files'
import { cleanPartialVersions, detail, ensureRoot, listProjects, listVersions, projectDir, readJson, writeJson } from '../src/main/store'
import { addToLibrary, classifyByExtension, listLibrary } from '../src/main/library'
import { attachPaths, readSidecar, removeAttachment } from '../src/main/attachments'
import { newProjectFolder, seedScores } from '../src/main/demo'
import type { RunEngine } from '../src/main/engine'

let home: string
let outside: string
let root: string
const linkDir = (from: string, to: string) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir')

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'Reel local paths é '))
  root = setupPaths(home).root
  outside = join(home, 'Elsewhere')
  mkdirSync(outside)
  await ensureRoot()
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe('local files and projects', () => {
  it('distinguishes absent paths from blocked ones before creating a directory', async () => {
    const missing = join(root, 'new')
    expect(checkedLocalStat(missing, root)).toBeUndefined()
    expect(() => checkedLocalStat(outside, root)).toThrow()
    expect(() => checkedLocalStat('//server/share')).toThrow()
    expect(localStat('https://example.invalid/clip.mp4')).toBeNull()
    expect(localStat(tmpdir())?.isDirectory()).toBe(true)
    await ensureLocalDirectory(missing, root)
    expect(localStat(missing, root)?.isDirectory()).toBe(true)
  })

  it('rejects a redirected Library before creating bins, seeding music or importing files', async () => {
    renameSync(libraryDir(), join(root, 'Saved'))
    linkDir(outside, libraryDir())
    const song = join(home, 'music.mp3')
    writeFileSync(song, 'song')
    await expect(ensureRoot()).rejects.toMatchObject({ code: 'UNSAFE_PATH' })
    await expect(seedScores()).rejects.toMatchObject({ code: 'UNSAFE_PATH' })
    await expect(classifyByExtension([song])).rejects.toMatchObject({ code: 'UNSAFE_PATH' })
    expect((await listLibrary()).every(bin => !bin.files.length)).toBe(true)
    expect(readdirSync(outside)).toEqual([])
  })

  it('skips linked project directories and reserves another name without changing their contents', async () => {
    linkDir(outside, join(projectsDir(), 'hello'))
    const existing = join(outside, 'app.json')
    writeFileSync(existing, '{"status":"ready"}')
    expect(() => projectDir('hello')).toThrow()
    expect(await newProjectFolder('Hello')).toBe('hello-2')
    expect(await listProjects()).toEqual([])
    const linked = join(projectsDir(), 'hello', 'app.json')
    expect(await readJson(linked, null)).toBeNull()
    await expect(writeJson(linked, { status: 'changing' })).rejects.toMatchObject({ code: 'UNSAFE_PATH' })
    expect(readFileSync(existing, 'utf8')).toBe('{"status":"ready"}')
  })

  it('does not traverse a redirected versions folder or delete unrecognized contents during recovery', async () => {
    const dir = projectDir(await newProjectFolder('A trip'))
    const versions = join(dir, 'versions')
    const temp = join(outside, 'notes.tmp')
    writeFileSync(temp, 'owned')
    linkDir(outside, versions)
    expect(await cleanPartialVersions(dir)).toEqual([])
    expect(await listVersions(dir)).toEqual([])
    expect(readFileSync(temp, 'utf8')).toBe('owned')
    renameSync(versions, join(dir, 'old link'))
    mkdirSync(versions)
    linkDir(outside, join(versions, 'v1'))
    for (const name of ['my folder', 'v2']) {
      mkdirSync(join(versions, name))
      writeFileSync(join(versions, name, 'notes.txt'), 'leave alone')
    }
    expect(await cleanPartialVersions(dir)).toEqual([])
    expect(readFileSync(join(versions, 'v2', 'notes.txt'), 'utf8')).toBe('leave alone')
  })

  it('builds previews only from this project and its local Library', async () => {
    const slug = await newProjectFolder('Sunrise')
    const dir = projectDir(slug)
    const privateFile = join(outside, 'private.jpg')
    writeFileSync(privateFile, 'private')
    writeFileSync(join(dir, 'photo.jpg'), 'local')
    writeFileSync(join(binDir('images'), 'light.jpg'), 'local')
    const files = ['photo.jpg', 'Library/Images/light.jpg', '//server/share/preview.jpg', privateFile, '../other.jpg']
    await writeJson(join(dir, 'project.json'), {
      title: 'Sunrise', sources: [{ path: '//server/share/source.mp4' }],
      broll: files.map((asset, i) => ({ id: String(i), asset }))
    })
    const project = await detail(slug)
    expect(project.sourceVideo).toBeNull()
    expect(Object.keys(project.brollThumbs)).toEqual(['0', '1'])
  })
})

describe('non-overwriting imports', () => {
  it('preserves an existing file while copying identically named files concurrently', async () => {
    const a = join(home, 'clip.jpg')
    const b = join(outside, 'clip.jpg')
    const existing = join(binDir('images'), 'clip.jpg')
    writeFileSync(a, 'a')
    writeFileSync(b, 'b')
    writeFileSync(existing, 'owned')
    const results = await Promise.all([classifyByExtension([a]), classifyByExtension([b])])
    expect(results.map(r => readFileSync(r[0].dest!, 'utf8'))).toEqual(['a', 'b'])
    expect(readFileSync(existing, 'utf8')).toBe('owned')
  })

  it.skipIf(process.platform === 'win32')('treats a dangling destination link as occupied', async () => {
    const source = join(home, 'sun.jpg')
    writeFileSync(source, 'photo')
    symlinkSync(join(outside, 'missing.jpg'), join(binDir('images'), 'sun.jpg'))
    const [result] = await classifyByExtension([source])
    expect(result.dest).toBe(join(binDir('images'), 'sun (2).jpg'))
    expect(readdirSync(outside)).toEqual([])
  })

  it('does not send network paths to the classifier or expose results outside a bin', async () => {
    const sibling = join(root, 'Library backup')
    mkdirSync(sibling)
    const local = join(sibling, 'other.jpg')
    writeFileSync(local, 'local')
    const engine = vi.fn(async () => ({ files: [{ dest: local }] }))
    const results = await addToLibrary(['//server/share/photo.jpg', local], engine as RunEngine, () => {})
    expect(engine).toHaveBeenCalledWith('classify', ['--root', root, local])
    expect(results.every(r => !r.dest)).toBe(true)
  })
})

describe('attachment ownership', () => {
  it('does not read or remove attachments through a redirected asset directory', async () => {
    const dir = projectDir(await newProjectFolder('Hello'))
    writeFileSync(join(dir, 'project.json'), '{}')
    mkdirSync(join(dir, 'work'))
    linkDir(outside, join(dir, 'work', 'assets'))
    const asset = 'work/assets/attach-01234567-test.png'
    const file = join(outside, 'attach-01234567-test.png')
    writeFileSync(file, 'owned')
    writeFileSync(file + '.attach.json', JSON.stringify({ asset, kind: 'image' }))
    expect(await readSidecar(dir, asset)).toBeNull()
    await removeAttachment(dir, asset, null)
    const engine = vi.fn()
    const result = await attachPaths({ runEngine: engine, log: () => {} }, dir, [{ path: file }, { path: '//server/logo.png' }])
    expect(result.attached).toEqual([])
    expect(engine).not.toHaveBeenCalled()
    expect(readFileSync(file, 'utf8')).toBe('owned')
  })

  it('keeps unrelated stills when an attachment names someone else’s thumbnail', async () => {
    const dir = projectDir(await newProjectFolder('Hello'))
    const asset = 'work/assets/attach-01234567-example.png'
    const thumb = 'work/thumbs/attach-aaaa1111-other.jpg'
    mkdirSync(join(dir, 'work', 'assets'), { recursive: true })
    mkdirSync(join(dir, 'work', 'thumbs'))
    writeFileSync(join(dir, asset), 'owned')
    writeFileSync(join(dir, thumb), 'separate')
    writeFileSync(join(dir, asset + '.attach.json'), JSON.stringify({ asset, thumb, kind: 'image' }))
    await removeAttachment(dir, asset, null)
    expect(readFileSync(join(dir, thumb), 'utf8')).toBe('separate')
  })
})
