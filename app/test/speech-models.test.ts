import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { APP_DIR, tempHome } from './helpers'
import { createModelManager, installedSpeechModels, modelName } from '../src/main/models'
import { engineEnv, initPaths, modelsDir, settingsFile } from '../src/main/paths'
import { loadSettings, saveSettings } from '../src/main/settings'
import type { SpeechModel } from '../src/shared/api'
import manifest from '../../engine/reelengine/models/speech-models.json'

async function cacheModel(name: SpeechModel) {
  const folder = join(modelsDir(), name)
  await mkdir(folder, { recursive: true })
  for (const file of Object.keys(manifest[name].files)) await writeFile(join(folder, file), 'test')
  return folder
}

describe('speech model preferences', () => {
  beforeEach(() => {
    const home = tempHome()
    vi.stubEnv('REELENGINE_MODEL', undefined)
    vi.stubEnv('REELEDITOR_MODELS_DIR', join(home, 'models'))
    // Use the live environment like Electron, so we can check what the next engine call receives.
    initPaths({
      isPackaged: false, resourcesPath: '', appDir: APP_DIR, documentsDir: home,
      userDataDir: join(home, 'user')
    })
  })
  afterEach(() => { vi.unstubAllEnvs() })

  it('discloses all installed speech sources and paths even after changing the active model', async () => {
    const manager = createModelManager(vi.fn(), vi.fn())
    const tiny = await cacheModel('tiny.en')
    const base = await cacheModel('base')
    await manager.select('small')
    expect(installedSpeechModels()).toHaveLength(2)
    expect(installedSpeechModels()).toEqual(expect.arrayContaining([
      expect.objectContaining({name:'tiny.en',destination:tiny,source:expect.stringContaining(manifest['tiny.en'].revision)}),
      expect.objectContaining({name:'base',destination:base,source:expect.stringContaining(manifest.base.revision)})
    ]))
    await unlink(join(base, 'model.bin'))
    expect(installedSpeechModels().map(m => m.name)).toEqual(['tiny.en'])
  })

  it('starts with English Small and offers exactly the four reviewed, pinned models', async () => {
    const engine = vi.fn()
    const manager = createModelManager(engine, vi.fn())
    const status = manager.status()
    expect(status.name).toBe('small.en')
    expect(status.choices?.map((choice) => choice.name)).toEqual(['small.en', 'tiny.en', 'base', 'small'])
    for (const option of status.choices!) {
      const entry = manifest[option.name]
      const chosen = await manager.select(option.name)
      const total = Object.values(entry.files).reduce((sum, file) => sum + file.size, 0)
      expect(option.total).toBe(total)
      expect(chosen).toMatchObject({
        name: option.name, total, source: `https://huggingface.co/${entry.repo}/tree/${entry.revision}`,
        destination: join(modelsDir(), option.name), installed: false, downloading: false, pct: 0
      })
      expect(engineEnv().REELENGINE_MODEL).toBe(option.name)
    }
    expect(engine).not.toHaveBeenCalled()
  })

  it('persists a selected model alongside unrelated settings and notifies the rest of the app', async () => {
    const onChange = vi.fn()
    const manager = createModelManager(vi.fn(), onChange)
    await saveSettings({ firstRunDone: true })
    const selected = await manager.select('base')
    expect(onChange).toHaveBeenCalledWith(selected)
    const root = join(modelsDir(), '..', 'projects')
    await saveSettings({ root })
    expect(await loadSettings()).toEqual({ firstRunDone: true, root, speechModel: 'base' })
    expect(modelName()).toBe('base')
  })

  it('keeps installed models, skips duplicate downloads and supports explicit repair', async () => {
    const engine = vi.fn(async () => ({}))
    const manager = createModelManager(engine, vi.fn())
    const dir = await cacheModel('tiny.en')
    expect(manager.status().choices).toContainEqual(expect.objectContaining({ name: 'tiny.en', installed: true }))
    expect((await manager.select('tiny.en')).installed).toBe(true)
    await manager.download()
    expect(engine).not.toHaveBeenCalled()
    const result = await manager.download(true)
    expect(engine).toHaveBeenCalledWith('download-model', ['--name', 'tiny.en'], expect.any(Function), expect.any(AbortSignal))
    expect(result).toMatchObject({ installed: true, downloading: false, pct: 100, bytes: result.total })
    expect(await manager.select('small')).toMatchObject({ installed: false, downloading: false, pct: 0 })
    expect(await readFile(join(dir, 'config.json'), 'utf8')).toBe('test')
    await unlink(join(dir, 'tokenizer.json'))
    expect((await manager.select('tiny.en')).installed).toBe(false)
  })

  it('rejects changes during an edit, another selection or an active download', async () => {
    let editing = true
    let complete!: () => void
    const engine = vi.fn(() => new Promise<void>((resolve) => { complete = resolve }))
    const manager = createModelManager(engine, vi.fn(), () => editing)
    expect(manager.status().editing).toBe(true)
    await expect(manager.select('tiny.en')).rejects.toMatchObject({ code: 'BUSY' })
    editing = false
    const selection = manager.select('base')
    await expect(manager.select('small')).rejects.toMatchObject({ code: 'BUSY' })
    await expect(manager.download()).rejects.toMatchObject({ code: 'BUSY' })
    await selection
    const download = manager.download()
    expect(manager.status().downloading).toBe(true)
    await expect(manager.select('tiny.en')).rejects.toMatchObject({ code: 'BUSY' })
    await cacheModel('base')
    complete()
    expect(await download).toMatchObject({ installed: true, downloading: false, name: 'base' })
    expect((await manager.select('tiny.en')).name).toBe('tiny.en')
  })

  it.each(['resolve', 'reject'])('locks model changes while preparing and handles cancellation before startup can %s', async (outcome) => {
    const engine = vi.fn()
    const onChange = vi.fn()
    let finish!: () => void
    const prepare = vi.fn((_signal: AbortSignal) => new Promise<void>((resolve, reject) => {
      finish = outcome === 'resolve' ? resolve : () => reject(new Error('Preparation interrupted'))
    }))
    const manager = createModelManager(engine, onChange, () => false, prepare)
    const download = manager.download()
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ downloading: true, pct: 0 }))
    await expect(manager.select('tiny.en')).rejects.toMatchObject({ code: 'BUSY' })
    manager.cancel()
    expect(prepare.mock.calls[0][0].aborted).toBe(true)
    await expect(manager.select('base')).rejects.toMatchObject({ code: 'BUSY' })
    finish()
    expect(await download).toMatchObject({ downloading: false, installed: false, error: null })
    expect(engine).not.toHaveBeenCalled()
    expect((await manager.select('base')).name).toBe('base')
  })

  it('rejects unknown values and ignores a tampered preference without changing the active model', async () => {
    const manager = createModelManager(vi.fn(), vi.fn())
    for (const value of ['../../outside', 'large-v3', 'constructor', false, { name: 'base' }]) {
      await expect(manager.select(value)).rejects.toMatchObject({ code: 'BAD_MODEL' })
    }
    await expect(saveSettings({ speechModel: '../outside' as SpeechModel })).rejects.toMatchObject({ code: 'BAD_MODEL' })
    await saveSettings({ firstRunDone: true })
    await writeFile(settingsFile(), JSON.stringify({ firstRunDone: true, speechModel: '../../outside' }))
    expect(await loadSettings()).toEqual({ firstRunDone: true, root: null })
    vi.stubEnv('REELENGINE_MODEL', '../outside')
    expect(manager.status().name).toBe('small.en')
  })

  it.skipIf(process.platform === 'win32')('does not count linked model folders or files as installed', async () => {
    const manager = createModelManager(vi.fn(), vi.fn())
    const dir = await cacheModel('small')
    await symlink(dir, join(modelsDir(), 'small.en'))
    expect(manager.status().installed).toBe(false)
    await unlink(join(dir, 'tokenizer.json'))
    await symlink(join(dir, 'config.json'), join(dir, 'tokenizer.json'))
    expect((await manager.select('small')).installed).toBe(false)
  })
})
