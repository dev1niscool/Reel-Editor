import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLAUDE_MODEL, CLAUDE_MODELS, codexModels } from '@reeleditor/ai'
import { createConnections, selectedModel } from '../src/main/ai-connections'
import { saveSettings, type Settings } from '../src/main/settings'

// Keep the real model allowlist, key parser and verification request builder.
// Neither a CLI, keyring, file nor a network is used by these tests.
vi.mock('@reeleditor/ai', async importOriginal => ({
  ...await importOriginal<typeof import('@reeleditor/ai')>(), codexModels: vi.fn()
}))
vi.mock('../src/main/settings', () => ({ saveSettings: vi.fn() }))

type Options = Parameters<typeof createConnections>[0]
type Provider = 'none' | 'codex-cli' | 'claude-api'
const synthetic = 'sk-ant-api00-' + 'test-only-'.repeat(4)
const replacement = synthetic + 'replacement'
const codex = { id: 'test-codex', label: 'Codex fixture' }
const alternative = CLAUDE_MODELS.find(m => m.id !== CLAUDE_MODEL)!
const endpoint = 'https://api.anthropic.com/v1/models/'
const metadata = (id: string) => Response.json({ type: 'model', id, lifecycle: 'active' })

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('Unexpected external request') }))
})
afterEach(() => {
  const unexpected = fetch
  vi.unstubAllGlobals()
  expect(unexpected).not.toHaveBeenCalled()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function fixture(provider: Provider = 'none', initial: Partial<Settings> = {}) {
  const settings: Settings = { firstRunDone: true, root: null, ...initial }
  const events: string[] = []
  const confirm = vi.fn<Options['confirm']>(async () => { events.push('consent'); return true })
  const changed = vi.fn(async () => { events.push('changed') })
  const key = {
    info: vi.fn(() => ({ saved: true, secure: true, destination: '/private/key.bin' })),
    get: vi.fn(async (): Promise<string | null> => { events.push('read'); return synthetic }),
    set: vi.fn(async (_key: string) => { events.push('store') }),
    forget: vi.fn(async () => { events.push('forget') })
  }
  const request = vi.fn<typeof fetch>(async url => {
    events.push('verify')
    return metadata(String(url).slice(endpoint.length))
  })
  const active = vi.fn<Options['ai']['active']>(async () => ({
    id: provider, label: provider, connected: provider !== 'none'
  }))
  const setActive = vi.fn<Options['ai']['setActive']>(async id => {
    if (id === 'replay') throw Error('Unexpected replay provider')
    events.push(id)
    provider = id
  })
  const running = vi.fn(() => false)
  const bin = vi.fn((): string | null => '/private/codex')
  vi.mocked(codexModels).mockResolvedValue([codex])
  vi.mocked(saveSettings).mockImplementation(async patch => {
    events.push('settings')
    return { ...settings, ...patch }
  })
  const connections = createConnections({
    settings, key, request, confirm, changed, bin, aiDir: '/private/cli',
    ai: { active, setActive } as unknown as Options['ai'],
    vendors: { running } as unknown as Options['vendors']
  })
  return { connections, settings, events, key, request, confirm, changed, bin, running, active, setActive }
}

it('lists only public model and storage details without reading or verifying credentials', async () => {
  const { connections, key, request, active, settings } = fixture()
  expect(connections.info()).toEqual({ ...key.info(), model: CLAUDE_MODEL })
  expect(codexModels).not.toHaveBeenCalled()
  const options = await connections.options()
  expect(codexModels).toHaveBeenCalledWith('/private/codex', '/private/cli')
  expect(options.codex).toEqual({ selected: 'auto', choices: [
    { id: 'auto', label: expect.stringContaining(codex.label) }, codex
  ] })
  expect(options.claude).toEqual({ selected: CLAUDE_MODEL, choices: CLAUDE_MODELS })
  expect(selectedModel(settings, 'codex')).toBeUndefined()
  expect(selectedModel(settings, 'claude')).toBe(CLAUDE_MODEL)
  for (const fn of [active, key.get, request]) expect(fn).not.toHaveBeenCalled()
})

it('keeps a missing Codex selection visible and offers automatic selection without a CLI', async () => {
  const { connections, bin, settings } = fixture('none', { codexModel: 'retired' })
  bin.mockReturnValueOnce(null)
  const { codex: list } = await connections.options()
  expect(codexModels).not.toHaveBeenCalled()
  expect(list.selected).toBe('retired')
  expect(list.choices.map(m => m.id)).toEqual(['auto', 'retired'])
  vi.mocked(codexModels).mockRejectedValueOnce(Error('unavailable'))
  await connections.choose('codex', 'auto')
  expect(selectedModel(settings, 'codex')).toBeUndefined()
  expect(saveSettings).toHaveBeenCalledWith({ codexModel: 'auto' })
})

it('resolves a retired Claude model consistently in settings, consent, verification and execution', async () => {
  const { connections, settings, request, confirm } = fixture('none', { claudeModel: 'retired-model' })
  expect(connections.info().model).toBe(CLAUDE_MODEL)
  expect((await connections.options()).claude.selected).toBe(CLAUDE_MODEL)
  expect(selectedModel(settings, 'claude')).toBe(CLAUDE_MODEL)
  await connections.choose('claude', CLAUDE_MODEL)
  expect(selectedModel(settings, 'claude')).toBe(CLAUDE_MODEL)
  expect(await connections.connect()).toBe(true)
  expect(confirm.mock.calls[0][0]).toContain(CLAUDE_MODELS[0].label)
  expect(request.mock.calls[0][0]).toBe(endpoint + CLAUDE_MODEL)
  expect(settings.claudeModel).toBe(CLAUDE_MODEL)
})

it('rejects invalid model IDs, mistaken providers and non-Claude credentials before any request', async () => {
  const { connections, key, confirm, request, setActive } = fixture()
  for (const [provider, model] of [['other', 'auto'], ['codex', CLAUDE_MODEL], ['claude', codex.id],
    ['claude', 'https://example.invalid'], ['codex', {}], ['claude', null]]) {
    await expect(connections.choose(provider, model)).rejects.toMatchObject({ code: 'MODEL_CHOICE' })
  }
  for (const bad of [null, {}, '', 'codex-session', 'sk-other', synthetic + '\nInjected']) {
    await expect(connections.connect(bad)).rejects.toMatchObject({ code: 'CLAUDE_FORMAT' })
  }
  for (const fn of [key.get, key.set, request, confirm, setActive, saveSettings]) expect(fn).not.toHaveBeenCalled()
  expect(connections.busy()).toBe(false)
})

it('updates only the requested preference, without connecting or reading keys for an inactive provider', async () => {
  const { connections, settings, key, request, confirm, setActive } = fixture('codex-cli')
  await connections.choose('claude', alternative.id)
  await connections.choose('codex', codex.id)
  await connections.choose('codex', codex.id)
  expect(vi.mocked(saveSettings).mock.calls).toEqual([[{ claudeModel: alternative.id }], [{ codexModel: codex.id }]])
  expect(selectedModel(settings, 'claude')).toBe(alternative.id)
  expect(selectedModel(settings, 'codex')).toBe(codex.id)
  for (const fn of [key.get, key.set, request, confirm, setActive]) expect(fn).not.toHaveBeenCalled()
})

it('requires model-specific paid consent, checks only Anthropic metadata and then replaces the grant', async () => {
  const { connections, key, request, confirm, events, settings } = fixture('codex-cli')
  expect(await connections.connect(replacement)).toBe(true)
  const [title, detail] = confirm.mock.calls[0]
  expect(title).toContain(CLAUDE_MODELS[0].label)
  expect(title).toMatch(/paid|billing/i)
  expect(detail).toMatch(/Pro and Max/)
  expect(detail).toContain('transcripts')
  expect(detail).toContain('api.anthropic.com')
  expect(detail).toContain(key.info().destination)
  expect(events).toEqual(['consent', 'verify', 'none', 'store', 'settings', 'claude-api', 'changed'])
  expect(request).toHaveBeenCalledTimes(1)
  const [url, init] = request.mock.calls[0]
  expect(url).toBe(endpoint + CLAUDE_MODEL)
  expect(init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error' })
  expect(init?.body).toBeUndefined()
  const headers = new Headers(init?.headers)
  expect(headers.get('x-api-key')).toBe(replacement)
  expect(headers.has('authorization')).toBe(false)
  expect(key.set).toHaveBeenCalledWith(replacement)
  expect(key.get).not.toHaveBeenCalled()
  expect(codexModels).not.toHaveBeenCalled()
  expect(JSON.stringify([title, detail, settings, connections.info()])).not.toContain(synthetic)
})

it('reuses a session-only key after confirmation without storing another copy', async () => {
  const { connections, key, events, confirm } = fixture('none', { claudeModel: alternative.id })
  key.info.mockReturnValue({ saved: true, secure: false, destination: 'Memory only' })
  expect(await connections.connect()).toBe(true)
  expect(confirm.mock.calls[0][1]).toContain('Memory only')
  expect(confirm.mock.calls[0][1]).not.toContain('Encrypted key location')
  expect(events).toEqual(['consent', 'read', 'verify', 'none', 'claude-api', 'changed'])
})

it('never reads or transmits a declined key or changes the previous provider', async () => {
  const { connections, confirm, events } = fixture('codex-cli')
  confirm.mockResolvedValue(false)
  expect(await connections.connect()).toBe(false)
  expect(await connections.connect(replacement)).toBe(false)
  expect(events).toEqual([])
  expect(connections.busy()).toBe(false)
})

it('does not send a missing or unrelated saved credential to Anthropic', async () => {
  const { connections, key, request, setActive } = fixture()
  for (const invalid of [null, 'codex-session']) {
    key.get.mockResolvedValueOnce(invalid)
    await expect(connections.connect()).rejects.toMatchObject({ code: 'CLAUDE_FORMAT' })
  }
  expect(request).not.toHaveBeenCalled()
  expect(setActive).not.toHaveBeenCalled()
})

it('keeps the old connection intact on verification failure and never repeats or exposes a key', async () => {
  const { connections, request, setActive, key } = fixture('codex-cli')
  request.mockRejectedValueOnce(Error(replacement))
    .mockResolvedValueOnce(Response.json({ error: replacement }, { status: 401 }))
    .mockResolvedValueOnce(metadata('wrong-model'))
  for (let i = 1; i <= 3; i++) {
    const error = await connections.connect(replacement).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'CLAUDE_VERIFY' })
    expect(JSON.stringify(error)).not.toContain(synthetic)
    expect(request).toHaveBeenCalledTimes(i)
    expect(connections.busy()).toBe(false)
  }
  for (const fn of [setActive, key.get, key.set, saveSettings]) expect(fn).not.toHaveBeenCalled()
})

it('reconfirms pricing and verifies the exact new model before switching an active Claude grant', async () => {
  const { connections, settings, request, confirm, events, key } = fixture('claude-api', { claudeModel: CLAUDE_MODEL })
  confirm.mockResolvedValueOnce(false)
  await connections.choose('claude', alternative.id)
  expect(events).toEqual([])
  expect(settings.claudeModel).toBe(CLAUDE_MODEL)
  await connections.choose('claude', alternative.id)
  expect(confirm.mock.calls[1][0]).toContain(alternative.label)
  expect(request.mock.calls[0][0]).toBe(endpoint + alternative.id)
  expect(events).toEqual(['consent', 'read', 'verify', 'none', 'settings', 'claude-api', 'changed'])
  expect(settings.claudeModel).toBe(alternative.id)
  expect(JSON.stringify(vi.mocked(codexModels).mock.calls)).not.toContain(synthetic)
  expect(key.set).not.toHaveBeenCalled()
})

it('stays local and announces the change if a replacement cannot be saved', async () => {
  const { connections, key, active, events } = fixture('claude-api')
  key.set.mockRejectedValueOnce(Error('locked'))
  await expect(connections.connect(replacement)).rejects.toThrow('locked')
  expect(events).toEqual(['consent', 'verify', 'none', 'changed'])
  expect((await active()).id).toBe('none')
  expect(saveSettings).not.toHaveBeenCalled()
})

it('leaves a failed price change disconnected with the original model preference', async () => {
  const { connections, active, settings, key, changed } = fixture('claude-api', { claudeModel: CLAUDE_MODEL })
  vi.mocked(saveSettings).mockRejectedValueOnce(Error('read-only'))
  await expect(connections.choose('claude', alternative.id)).rejects.toThrow('read-only')
  expect((await active()).id).toBe('none')
  expect(settings.claudeModel).toBe(CLAUDE_MODEL)
  expect(key.set).not.toHaveBeenCalled()
  expect(changed).toHaveBeenCalledOnce()
  expect(connections.busy()).toBe(false)
})

it('serializes connections and model changes against Codex sign-in and cancelled consent', async () => {
  const { connections, running, request, key } = fixture()
  running.mockReturnValueOnce(true)
  await expect(connections.connect(replacement)).rejects.toMatchObject({ code: 'MODEL_CHOICE' })
  const pending = connections.connect()
  expect(connections.busy()).toBe(true)
  const competing = connections.choose('codex', codex.id)
  connections.cancel()
  await expect(competing).rejects.toMatchObject({ code: 'MODEL_CHOICE' })
  expect(await pending).toBe(false)
  expect(connections.busy()).toBe(false)
  expect(key.get).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

it('ignores late verification after forgetting and never signs a Codex user out', async () => {
  const { connections, request, key, setActive } = fixture('codex-cli')
  const started = deferred<void>()
  const reply = deferred<Response>()
  request.mockImplementationOnce(() => { started.resolve(); return reply.promise })
  const pending = connections.connect(replacement)
  await started.promise
  const forgotten = connections.forget()
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
  reply.resolve(metadata(CLAUDE_MODEL))
  await forgotten
  expect(await pending).toBe(false)
  expect(key.forget).toHaveBeenCalledOnce()
  expect(key.set).not.toHaveBeenCalled()
  expect(setActive).not.toHaveBeenCalled()
})

it('disconnects an active Claude account before deleting its stored key', async () => {
  const { connections, events } = fixture('claude-api')
  await connections.forget()
  expect(events).toEqual(['none', 'changed', 'forget'])
})

it('deduplicates a delayed forget and blocks a new grant until deletion finishes', async () => {
  const { connections, active, key, confirm, request } = fixture()
  const status = deferred<Awaited<ReturnType<typeof active>>>()
  active.mockReturnValueOnce(status.promise)
  const first = connections.forget()
  const second = connections.forget()
  expect(connections.busy()).toBe(true)
  await expect(connections.connect(replacement)).rejects.toMatchObject({ code: 'MODEL_CHOICE' })
  await expect(connections.choose('claude', alternative.id)).rejects.toMatchObject({ code: 'MODEL_CHOICE' })
  expect(active).toHaveBeenCalledOnce()
  for (const fn of [request, confirm, key.set, key.forget]) expect(fn).not.toHaveBeenCalled()
  status.resolve({ id: 'none', label: 'Local', connected: false })
  await Promise.all([first, second])
  expect(key.forget).toHaveBeenCalledOnce()
  expect(connections.busy()).toBe(false)
  expect(await connections.connect(replacement)).toBe(true)
  expect(key.set).toHaveBeenCalledWith(replacement)
})

it('unlocks the controls after an unsuccessful deletion so the user can retry', async () => {
  const { connections, key } = fixture()
  key.forget.mockRejectedValueOnce(Error('locked'))
  await expect(connections.forget()).rejects.toThrow('locked')
  expect(connections.busy()).toBe(false)
  await connections.forget()
  expect(key.forget).toHaveBeenCalledTimes(2)
})
