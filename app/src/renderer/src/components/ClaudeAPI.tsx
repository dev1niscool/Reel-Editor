import { useCallback, useEffect, useRef, useState } from 'react'
import { reel } from '../api'
import { useEditingProvider } from './provider'
import { ProviderDisclosure } from './connect'
import { ModelPicker, type ModelPreferences } from './ProviderModels'
import { Details } from './Software'
import { Confirm, Spinner } from './ui'
import { Icon } from './icons'

type KeyInfo = Awaited<ReturnType<typeof reel.ai.claudeInfo>>
type Action = 'connect' | 'disconnect' | 'forget'
const MODEL_NAMES: Record<string, string> = {
  'claude-haiku-5-5': 'Claude Haiku 5.5',
  'claude-sonnet-5': 'Claude Sonnet 5',
  'claude-opus-5': 'Claude Opus 5'
}
export const USING_CLAUDE = 'Claude API is on. Anthropic bills API usage separately.'

// Never render an IPC exception or provider response near a password field.
function actionError(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null
  switch (code) {
    case 'CLAUDE_FORMAT': return 'Enter a valid API key for one workspace from Anthropic Console.'
    case 'CLAUDE_VERIFY': return 'Couldn’t verify this key. Check your internet connection and your workspace’s model access.'
    case 'CLAUDE_KEY': return 'Couldn’t access the API key. Check secure storage on this computer.'
    case 'BUSY': return 'Finish your current edit before changing providers.'
    default: return 'Couldn’t update the Claude API connection. Please try again.'
  }
}

/** Reading local metadata never verifies a key or activates the provider. */
export function ClaudeAPI({ onConnected, models }: { onConnected: () => void; models?: ModelPreferences }) {
  const service = useEditingProvider()
  const active = service === 'Claude API'
  const [info, setInfo] = useState<KeyInfo | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [typed, setTyped] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const revision = useRef(0)
  const mounted = useRef(false)
  const busy = !!action || !!models?.pending
  const model = models?.options?.claude.selected ?? info?.model ?? ''

  const refresh = useCallback(async () => {
    const request = ++revision.current
    setLoadFailed(false)
    try {
      const metadata = await reel.ai.claudeInfo()
      if (request === revision.current) setInfo(metadata)
    } catch {
      if (request === revision.current) { setInfo(null); setLoadFailed(true) }
    }
  }, [])
  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => { revision.current++; mounted.current = false }
  }, [refresh, active])

  useEffect(() => {
    const field = input.current
    setTyped(false)
    return () => { if (field) field.value = '' }
  }, [service, info?.saved])

  const update = async (next: Action) => {
    if (busy) return
    setAction(next)
    setError('')
    setNotice('')
    try {
      if (next === 'forget') {
        await reel.ai.forgetClaude()
        setNotice('Reel Editor forgot this API key.')
      } else if (next === 'disconnect') {
        await reel.ai.setActive('none')
        setNotice('Disconnected. Your key is available for reconnection.')
      } else {
        // Uncontrolled input. Clear the DOM value before native consent or verification.
        let pending: Promise<boolean>
        if (info?.saved) pending = reel.ai.connectClaude()
        else {
          const field = input.current
          if (!info || !field?.value.trim()) return
          try { pending = reel.ai.connectClaude(field.value.trim()) }
          finally { field.value = ''; setTyped(false) }
        }
        if (!await pending) { setNotice('Connection cancelled.'); return }
        if (mounted.current) onConnected()
      }
      if (mounted.current) await refresh()
    } catch (e) {
      setError(actionError(e))
    } finally {
      setAction(null)
    }
  }

  return (
    <section className="panel stack connection claude-api" id="claude-api" data-testid="claude-api" tabIndex={-1}>
      <div className="row">
        <Icon name="lock" size={20} /><h2>Claude API</h2>
        <span className="spacer" />
        <span className="muted-sm">{active ? 'Active' : 'Optional'} · Paid API</span>
      </div>
      <p className="muted" data-testid="claude-billing">
        <strong>Anthropic bills API usage separately.</strong> Third-party subscription sign-in requires Anthropic’s approval.
        Reel Editor doesn’t use Claude Pro or Max and never switches to the paid API automatically.
      </p>
      {models && <ModelPicker provider="claude" models={models} disabled={!!action} />}
      <ProviderDisclosure anthropic />
      {info && (
        <>
          <details className="components claude-details">
            <summary>{models ? 'Connection details' : (MODEL_NAMES[model] ?? model) + ' · Connection details'}</summary>
            <Details rows={{
              Model: model,
              'Key check': 'https://api.anthropic.com/v1/models/' + model,
              Requests: 'https://api.anthropic.com/v1/messages',
              Storage: info.secure ? info.destination : 'Memory only for this session'
            }} />
          </details>
          <p className="muted-sm" id="claude-storage" data-testid="claude-storage">
            {info.secure
              ? 'Reel Editor uses system encryption to save your key on this computer after you connect.'
              : 'Session only. Secure storage is unavailable. Your key stays in memory until you quit Reel Editor or forget it.'}
          </p>
        </>
      )}
      {loadFailed && <div className="row">
        <span className="muted-sm" role="alert">Couldn’t check local key storage.</span>
        <button className="btn small" onClick={refresh}>Retry</button>
      </div>}
      {!loadFailed && !info && <Spinner />}
      {active && <div className="banner good" data-testid="claude-connected">
        <Icon name="done" /><span>{USING_CLAUDE}</span>
      </div>}
      {error && <p className="banner error" role="alert">{error}</p>}
      {notice && <p className="muted-sm" role="status">{notice}</p>}
      {info && !active && !info.saved && (
        <label className="claude-entry">
          <span>API key for one workspace from Anthropic Console</span>
          <input type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" autoCorrect="off"
            ref={input} className="input" aria-label="Anthropic API key" aria-describedby="claude-storage"
            placeholder="Paste your Anthropic API key" data-testid="claude-key" disabled={busy}
            onChange={(e) => setTyped(!!e.target.value.trim())} />
        </label>
      )}
      {active && <p className="muted-sm">Disconnect to edit locally and keep your key. Forget the key to remove it from Reel Editor.</p>}
      {(info || active) && <div className="row wrap">
        {active ? (
          <button className="btn small" data-testid="disconnect-claude" disabled={busy} onClick={() => update('disconnect')}>
            {action === 'disconnect' && <Spinner />} Disconnect Claude
          </button>
        ) : (
          <button className="btn" disabled={busy || (!info?.saved && !typed)} data-testid="connect-claude" onClick={() => update('connect')}>
            {action === 'connect' && <Spinner />}
            {info?.saved ? info.secure ? 'Connect with saved key' : 'Connect with session key' : 'Connect Claude API'}
          </button>
        )}
        {(info?.saved || active) && <button className="btn small ghost danger" disabled={busy} data-testid="forget-claude" onClick={() => setConfirm(true)}>
          {action === 'forget' && <Spinner />} Forget key
        </button>}
        {service === 'ChatGPT' && <span className="muted-sm">Connecting will switch editing from ChatGPT.</span>}
      </div>}
      {confirm && <Confirm title="Forget the Claude API key?"
        body={(active ? 'Editing will return to local mode. ' : '') + 'Reel Editor will remove its copy. The key stays valid at Anthropic.'}
        no="Cancel" yes="Forget key" danger onNo={() => setConfirm(false)} onYes={() => {
          setConfirm(false)
          void update('forget')
        }} />}
    </section>
  )
}
