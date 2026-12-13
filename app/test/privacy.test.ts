import { describe, expect, it, vi } from 'vitest'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setupPaths } from './helpers'
import { engineEnv, settingsFile } from '../src/main/paths'
import { loadSettings, saveSettings } from '../src/main/settings'
import { createModelManager, modelInstalled } from '../src/main/models'
import { readWords, listVersions } from '../src/main/store'
import type { ProjectJson } from '../src/shared/api'

describe('a private editing session', () => {
  it('forces offline inference without optional telemetry in the engine child process', () => {
    setupPaths()
    const env = engineEnv()
    const flags = Object.fromEntries(Object.entries(env).filter(([key]) => /^(HF_HUB_|TRANSFORMERS_OFFLINE|DO_NOT_TRACK|ORT_DISABLE_TELEMETRY)/.test(key)))
    expect(flags).toMatchObject({
      DO_NOT_TRACK: '1', ORT_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_IMPLICIT_TOKEN: '1',
      HF_HUB_DISABLE_XET: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1'
    })
  })
  it('never carries over automatic checks or provider selection', async () => {
    setupPaths()
    await saveSettings({firstRunDone: true})
    await writeFile(settingsFile(), JSON.stringify({firstRunDone: true, aiAutoPicked: true, updateEnabled: true, root: 'relative'}))
    expect(await loadSettings()).toEqual({firstRunDone: true, root: null})
    await saveSettings({firstRunDone: false})
    expect(JSON.parse(await readFile(settingsFile(), 'utf8'))).toEqual({firstRunDone: false, root: null})
  })
  it('requires a local tokenizer, vocabulary, model and config, and never starts downloading from a status check', async () => {
    const { home } = setupPaths()
    const run = vi.fn(async () => ({}))
    const m = createModelManager(run, () => {})
    m.status()
    expect(run).not.toHaveBeenCalled()
    for (const f of ['model.bin', 'config.json', 'vocabulary.txt']) await writeFile(join(home, f), 'test')
    expect(modelInstalled(home)).toBe(false)
    await writeFile(join(home, 'tokenizer.json'), 'test')
    expect(modelInstalled(home)).toBe(true)
    await writeFile(join(home, 'config.json'), '')
    expect(modelInstalled(home)).toBe(false)
  })
  it('a transcript can never redirect to content outside this project', async () => {
    const { home } = setupPaths()
    await mkdir(join(home, 'example'))
    await writeFile(join(home, 'other.json'), '{"words":[{"w":"unrelated"}]}')
    expect(await readWords(join(home,'example'), {transcript: {file:'../other.json'}} as ProjectJson)).toEqual([])
  })
  it('uses per-version output timestamps for playback, including repeated words', async () => {
    const { home } = setupPaths()
    const d = join(home, 'versions', 'v1')
    await mkdir(d, {recursive:true})
    const words = [{id:'w1',s:0,e:0.5,w:'Hi'},{id:'w1',s:0.6,e:1,w:'Hi'}]
    await writeFile(join(d,'export.mp4'), 'clip')
    await writeFile(join(d,'timeline.json'), JSON.stringify({duration:1,words}))
    expect((await listVersions(home))[0].words).toEqual(words)
  })
})
