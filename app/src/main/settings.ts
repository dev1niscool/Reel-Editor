import { promises as fs } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { settingsFile } from './paths'
import { readJson, serialized, writeJson } from './store'
import { isSpeechModel, type SpeechModel } from '../shared/speech-models'

export interface Settings {
  firstRunDone: boolean
  root: string | null
  speechModel?: SpeechModel
  codexModel?: string
  claudeModel?: string
}

export async function loadSettings(): Promise<Settings> {
  const saved = await readJson<Partial<Settings> | null>(settingsFile(), null)
  const root = saved?.root
  return {
    firstRunDone: saved?.firstRunDone === true,
    ...(typeof saved?.codexModel === 'string' ? { codexModel: saved.codexModel } : {}),
    ...(typeof saved?.claudeModel === 'string' ? { claudeModel: saved.claudeModel } : {}),
    ...(isSpeechModel(saved?.speechModel) ? { speechModel: saved.speechModel } : {}),
    root: typeof root === 'string' && isAbsolute(root) && !/^[\\/]{2}/.test(root) ? root : null
  }
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  if (patch.speechModel !== undefined && !isSpeechModel(patch.speechModel)) {
    throw { code: 'BAD_MODEL', userMessage: 'Choose a supported speech model.' }
  }
  const path = settingsFile()
  return serialized(path, async () => {
    const next = { ...(await loadSettings()), ...patch }
    await fs.mkdir(dirname(path), { recursive: true })
    await writeJson(path, next)
    return next
  })
}
