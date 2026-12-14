import { CLAUDE_MODEL, CLAUDE_MODELS, codexModels, isClaudeKey, verifyClaudeKey, type ReelEditorAI } from '@reeleditor/ai'
import type { createClaudeKey } from './claude-key'
import { saveSettings, type Settings } from './settings'
import type { VendorConnect } from './vendor-connect'

type Provider = 'codex' | 'claude'
type Options = {
  settings: Settings
  key: ReturnType<typeof createClaudeKey>
  ai: ReelEditorAI
  vendors: VendorConnect
  bin(): string | null
  aiDir: string
  confirm(message: string, detail: string): Promise<boolean>
  changed(): Promise<void>
  request?: typeof fetch
}

const invalid = () => ({ code:'MODEL_CHOICE', userMessage:'Choose an available model in Settings. Finish any connection in progress first.' })
const keyError = () => ({ code:'CLAUDE_FORMAT', userMessage:'Use a developer API key for one Anthropic workspace.' })

// Only the main process reads stored keys, chooses endpoints and grants spending consent.
export function createConnections(o: Options) {
  let pending: AbortController | null = null
  let forgetting: Promise<void> | null = null
  const claude = () => CLAUDE_MODELS.find(m => m.id === o.settings.claudeModel) ?? CLAUDE_MODELS[0]
  function info() { return { ...o.key.info(), model: claude().id } }
  async function options() {
    const bin = o.bin()
    const list = bin ? await codexModels(bin, o.aiDir).catch(() => []) : []
    const first = list[0]
    const choices = [{ id:'auto', label: first ? 'Automatic (' + first.label + ')' : 'Automatic' }, ...list]
    const selected = o.settings.codexModel || 'auto'
    if (!choices.some(c => c.id === selected)) choices.push({ id:selected, label:'Unavailable — choose another model' })
    return { codex:{ selected, choices }, claude:{ selected:claude().id, choices:[...CLAUDE_MODELS] } }
  }
  async function exclusive<T>(fn: (signal: AbortSignal) => Promise<T>) {
    if (pending || forgetting || o.vendors.running()) throw invalid()
    pending = new AbortController()
    try { return await fn(pending.signal) }
    finally { pending = null }
  }
  async function activate(signal: AbortSignal, modelId: string, supplied?: unknown) {
    const model = CLAUDE_MODELS.find(m => m.id === modelId)
    if (!model) throw invalid()
    if (supplied !== undefined && !isClaudeKey(supplied)) throw keyError()
    const storage = o.key.info()
    const approved = await o.confirm('Use ' + model.label + ' with paid Anthropic API billing?', [
      'Anthropic requires prior approval for third-party subscription sign-in. Reel Editor uses a developer API key. Claude Pro and Max do not cover this usage.',
      'While connected, new imports, scripts and edits may each make several billed requests to api.anthropic.com. Rates vary by model. Disconnect in Settings to stop future requests.',
      'Anthropic receives text including transcripts, notes, titles, style rules, settings and media names. Your video, audio and image files stay local. Automatic visuals can send short topic searches to Wikimedia Commons, Flickr, NASA and iNaturalist.',
      'Checking access sends the key to Anthropic without generating text. ' + (storage.secure ? 'Encrypted key location: ' : '') + storage.destination
    ].join('\n\n'))
    if (!approved || signal.aborted) return false
    const key = supplied ?? await o.key.get()
    if (!isClaudeKey(key)) throw keyError()
    try { await verifyClaudeKey(key, signal, o.request, modelId) }
    catch {
      if (signal.aborted) return false
      throw { code:'CLAUDE_VERIFY', userMessage:'Could not verify the API key. Check your internet connection, workspace key and model access.' }
    }
    if (signal.aborted) return false
    // Retire the old grant before replacing any account or pricing choice.
    await o.ai.setActive('none')
    try {
      if (signal.aborted) return false
      if (supplied !== undefined) await o.key.set(key)
      if (signal.aborted) return false
      if (o.settings.claudeModel !== modelId) {
        await saveSettings({ claudeModel:modelId })
        o.settings.claudeModel = modelId
      }
      if (signal.aborted) return false
      await o.ai.setActive('claude-api')
      return !signal.aborted
    } finally { await o.changed() }
  }
  return {
    info, options,
    busy: () => !!pending || !!forgetting,
    cancel: () => pending?.abort(),
    connect: (key?: unknown) => exclusive(signal => activate(signal, claude().id, key)),
    forget() {
      if (forgetting) return forgetting
      pending?.abort()
      forgetting = (async () => {
        if ((await o.ai.active()).id === 'claude-api') {
          await o.ai.setActive('none')
          await o.changed()
        }
        await o.key.forget()
      })().finally(() => { forgetting = null })
      return forgetting
    },
    choose: (provider: unknown, id: unknown) => exclusive(async signal => {
      if ((provider !== 'codex' && provider !== 'claude') || typeof id !== 'string') throw invalid()
      const current = (await options())[provider]
      if (current.selected === id || signal.aborted) return
      if (!current.choices.some(m => m.id === id)) throw invalid()
      if (provider === 'claude' && (await o.ai.active()).id === 'claude-api') {
        if (!signal.aborted) await activate(signal, id)
        return
      }
      if (signal.aborted) return
      const patch = provider === 'codex' ? { codexModel:id } : { claudeModel:id }
      await saveSettings(patch)
      Object.assign(o.settings, patch)
    })
  }
}

export function selectedModel(settings: Settings, provider: Provider): string | undefined {
  if (provider === 'claude') return CLAUDE_MODELS.find(m => m.id === settings.claudeModel)?.id ?? CLAUDE_MODEL
  return settings.codexModel === 'auto' ? undefined : settings.codexModel
}
