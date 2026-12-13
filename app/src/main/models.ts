// The desktop selects from the engine's pinned manifest. Only download() contacts the network.
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import speechModels from '../../../engine/reelengine/models/speech-models.json'
import { isSpeechModel, SPEECH_MODELS } from '../shared/speech-models'
import type { ModelStatus } from '../shared/api'
import { engineMode, modelsDir } from './paths'
import { saveSettings } from './settings'
import { toUserError, type RunEngine } from './engine'

type ManifestName = keyof typeof speechModels

// Keep support for developers running a different, explicitly pinned engine model.
export function modelName(): ManifestName {
  const name = process.env.REELENGINE_MODEL ?? 'small.en'
  return Object.hasOwn(speechModels, name) ? name as ManifestName : 'small.en'
}

function metadata(name: ManifestName) {
  const model = speechModels[name]
  return {
    name,
    destination: join(modelsDir(), name),
    source: `https://huggingface.co/${model.repo}/tree/${model.revision}`,
    total: Object.values(model.files).reduce((n, f) => n + f.size, 0)
  }
}

/** Fast local presence check. The engine verifies the pinned digests before loading a model. */
export function modelInstalled(dir = join(modelsDir(), modelName()), required?: string[]): boolean {
  try {
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false
    if (existsSync(join(dir, '.fake')) && engineMode() === 'real') return false
    const present = (file: string): boolean => {
      const stat = lstatSync(join(dir, file), { throwIfNoEntry: false })
      return !!stat?.isFile() && stat.size > 0
    }
    if (required) return required.every(present)
    return present('model.bin') && present('config.json') && present('tokenizer.json')
      && (present('vocabulary.txt') || present('vocabulary.json'))
  } catch {
    return false
  }
}

function available(name: ManifestName): boolean {
  return modelInstalled(join(modelsDir(), name), Object.keys(speechModels[name].files))
}

/** Include inactive models too. Switching a selection never uninstalls an earlier model. */
export function installedSpeechModels() {
  return (Object.keys(speechModels) as ManifestName[]).filter(available).map(metadata)
}

export function createModelManager(
  runEngine: RunEngine, onChange: (s: ModelStatus) => void, editing = () => false,
  prepare?: (signal: AbortSignal) => Promise<void>
) {
  // Settings are restored after this manager is constructed. Read the active name on demand.
  let state: ModelStatus | undefined
  let abort: AbortController | null = null
  let selecting = false

  function status(): ModelStatus {
    const name = modelName()
    const choices = SPEECH_MODELS.map((id) => ({
      name: id, installed: available(id), total: metadata(id).total
    }))
    const installed = choices.find((choice) => choice.name === name)?.installed ?? available(name)
    const progress = state?.name === name ? state : { downloading: false, pct: 0, bytes: 0, error: null }
    state = { ...progress, ...metadata(name), installed, choices, editing: editing() }
    return state
  }

  const publish = (patch: Partial<ModelStatus>): ModelStatus => {
    state = { ...(state ?? status()), ...patch }
    onChange(state)
    return state
  }

  return {
    status,
    async select(name: unknown): Promise<ModelStatus> {
      if (!isSpeechModel(name)) throw { code: 'BAD_MODEL', userMessage: 'Choose a supported speech model.' }
      if (selecting || abort || editing()) {
        throw { code: 'BUSY', userMessage: 'Wait for your edits and downloads to finish before switching models.' }
      }
      selecting = true
      try {
        await saveSettings({ speechModel: name })
        process.env.REELENGINE_MODEL = name
        return publish(status())
      } finally {
        selecting = false
      }
    },
    async download(repair = false): Promise<ModelStatus> {
      if (selecting) throw { code: 'BUSY', userMessage: 'Wait for the speech model selection to finish.' }
      if (abort) return status()
      const selected = status()
      if (!repair && selected.installed) return publish({ pct: 100, bytes: selected.total, error: null })
      abort = new AbortController()
      const { signal } = abort
      publish({ downloading: true, error: null, pct: 0, bytes: 0 })
      try {
        if (prepare) await prepare(signal)
        signal.throwIfAborted()
        await runEngine('download-model', ['--name', selected.name], (p) => {
          if (!signal.aborted) publish({ pct: Math.round(p.pct), bytes: Math.round(selected.total * p.pct / 100) })
        }, signal)
        signal.throwIfAborted()
        if (!status().installed) throw { code: 'MODEL_MISSING', userMessage: 'The model is incomplete. Try downloading it again.' }
        return publish({ downloading: false, pct: 100, bytes: selected.total })
      } catch (e) {
        const err = toUserError(e)
        return publish({ ...status(), downloading: false, error: signal.aborted || err.code === 'CANCELLED' ? null : err.userMessage })
      } finally {
        abort = null
      }
    },
    cancel(): void {
      abort?.abort()
    }
  }
}
