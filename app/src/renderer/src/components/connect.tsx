import { useEffect, useRef, useState } from 'react'
import type { InstallInfo, InstallProgress, ModelStatus, SpeechModel, VendorInfo } from '../../../shared/api'
import { reel, userMessage } from '../api'
import { Progress, Spinner } from './ui'
import { Icon } from './icons'
import { Details, fileSize } from './Software'
import { useEditingProvider } from './provider'
import { PHOTO_SOURCES, VISUAL_TERMS } from './PhotoCredits'
import { ModelPicker, type ModelPreferences } from './ProviderModels'

export const USING_CODEX = 'Using ChatGPT through the Codex CLI.'

export function ProviderDisclosure({ anthropic = false }: { anthropic?: boolean }) {
  return (
    <div className="disclosure">
      <Icon name="shield" size={18} />
      <div>
        <h3>What goes to {anthropic ? 'Anthropic' : 'OpenAI'}</h3>
        <p>While connected, Reel Editor may share transcripts, titles, script ideas, notes, post drafts, edit settings, style rules, and media file names and metadata. {anthropic
          ? 'Your key authenticates API requests.'
          : 'Codex sends account and session details.'} Your video, audio and images stay on your computer.</p>
        <h3>Automatic visuals</h3>
        <p data-testid={anthropic ? 'claude-visuals-consent' : 'visuals-consent'}>
          By default, connected edits use your Library and send short search terms from your transcript to {PHOTO_SOURCES} to find photos and video B-roll. You can turn this off before import. {VISUAL_TERMS}
        </p>
      </div>
    </div>
  )
}

/** Preserve progress if the user moves between Settings and the connection screen. */
let download: { file: InstallInfo; result: Promise<InstallInfo | null> } | null = null

/** Account checks require user action. Settings reads the bundled model list offline. */
export function ConnectAI({ onConnected, models }: { onConnected?: () => void; models?: ModelPreferences }) {
  const service = useEditingProvider()
  const connected = service === 'ChatGPT'
  const [info, setInfo] = useState<VendorInfo | null>(null)
  const [file, setFile] = useState<InstallInfo | null>(null)
  const [progress, setProgress] = useState<InstallProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(false)
  const controls = useRef<HTMLDivElement>(null)

  const run = async (fn: () => Promise<void>) => {
    setError(null)
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const follow = (current: NonNullable<typeof download>) => run(async () => {
    setFile(current.file)
    setProgress({ bytes: 0, total: current.file.bytes, stage: 'downloading' })
    try {
      const result = await current.result
      if (result?.installed) {
        if (live.current) void models?.refresh()
        setFile(result)
        setInfo({ vendor: 'chatgpt', state: 'signed_out', step: 'idle' })
      } else {
        setInfo({ vendor: 'chatgpt', state: 'missing', step: 'idle', message: 'Installation cancelled. No account was connected.' })
      }
    } finally {
      setProgress(null)
    }
  })

  useEffect(() => {
    live.current = true
    const offProgress = reel.ai.onInstall(setProgress)
    const offVendor = reel.ai.onVendor((i) => { if (i.vendor === 'chatgpt') setInfo(i) })
    if (download) void follow(download)
    return () => { live.current = false; offVendor(); offProgress() }
  }, [])

  useEffect(() => {
    if (info || progress || error) controls.current?.scrollIntoView({ block: 'nearest' })
  }, [info, progress?.stage, error])

  const check = () => run(async () => {
    const release = await reel.ai.installInfo()
    setFile(release)
    setInfo(release?.installed
      ? await reel.ai.vendorStatus('chatgpt')
      : { vendor: 'chatgpt', state: 'missing', step: 'idle' })
  })
  const install = () => {
    if (!file || file.installed || download) return
    download = { file, result: reel.ai.install().finally(() => { download = null }) }
    void follow(download)
  }
  const connect = () => run(async () => {
    const result = await reel.ai.vendorConnect('chatgpt')
    setInfo(result)
    if (result.step === 'done' && live.current) onConnected?.()
  })
  const disconnect = () => run(async () => {
    await reel.ai.setActive('none')
  })
  const signOut = () => run(async () => {
    await reel.ai.signOut()
    setInfo(null)
    setFile(null)
  })
  const pending = info?.step === 'signing_in'
  const installed = info?.state === 'ready' || info?.state === 'signed_out'
  const percentage = progress && progress.total ? Math.floor(100 * progress.bytes / progress.total) : 0

  return (
    <div className="stack connection">
      <div className="row">
        <Icon name="sparkles" size={21} />
        <h2>ChatGPT via Codex</h2>
        <span className="spacer" />
        <span className="muted-sm">{connected ? 'Active' : 'Optional'}</span>
      </div>
      <p className="muted">
        Use your ChatGPT plan for creative cuts, script drafts and more flexible editing notes. Plan limits apply.
        {service === 'Claude API' && ' Connecting will switch editing from the Claude API.'}
      </p>
      {models && <ModelPicker provider="codex" models={models} disabled={busy} />}
      <ProviderDisclosure />
      <p className="muted-sm">Reel Editor uses its own verified copy of Codex with a separate ChatGPT sign-in. Other Codex installations are left alone.</p>
      {file && (
        <div className="package-info" data-testid="codex-details">
          <h3>Codex CLI {file.version}</h3>
          <Details rows={{ Source: file.source, Program: file.destination, 'Sign-in folder': file.home, Download: fileSize(file.bytes), 'SHA-256': file.sha256 }} />
        </div>
      )}
      <div className="stack vendor" data-testid="vendor-chatgpt" data-step={info?.step ?? 'idle'} data-state={info?.state ?? 'unchecked'} ref={controls}>
        {error && <p className="banner error" role="alert">{error}</p>}
        {connected ? (
          <>
            <div className="banner good" data-testid="ai-connected-banner">
              <Icon name="done" />
              <span data-testid="ai-connected">{USING_CODEX}</span>
            </div>
            <p className="muted-sm">Disconnect to return to local editing and stay signed in. Sign out to also end this app’s Codex session.</p>
            <div className="row wrap">
              <button className="btn small" onClick={disconnect} disabled={busy} data-testid="use-no-ai">Disconnect</button>
              <button className="btn small ghost" onClick={signOut} disabled={busy} data-testid="sign-out-codex">Sign out</button>
              {!file && <button className="btn small ghost" onClick={check} disabled={busy}>Show installation</button>}
            </div>
          </>
        ) : progress ? (
          <>
            <Progress pct={percentage} label="Installing Codex" />
            <div className="row">
              <p className="muted-sm" role="status">{progress.stage === 'downloading' ? 'Downloading Codex · ' + percentage + '%' : progress.stage === 'verifying' ? 'Verifying download…' : 'Installing Codex…'}</p>
              <span className="spacer" />
              <button className="btn small" onClick={() => reel.ai.cancelInstall().catch((e) => setError(userMessage(e)))} data-testid="cancel-codex-install">Cancel</button>
            </div>
          </>
        ) : pending ? (
          <>
            <p className="muted row" role="status"><Spinner /> Finish signing in on OpenAI’s page in your browser.</p>
            <div className="row">
              <button className="btn small" onClick={() => reel.ai.vendorSignInAgain('chatgpt').catch((e) => setError(userMessage(e)))} data-testid="vendor-again-chatgpt">Reopen sign-in</button>
              <button className="btn small ghost" onClick={() => reel.ai.vendorCancel('chatgpt').catch((e) => setError(userMessage(e)))} data-testid="vendor-cancel-chatgpt">Cancel</button>
            </div>
          </>
        ) : (
          <>
            {info && <p className="muted" data-testid="vendor-message-chatgpt" role="status">
              {info.message || (installed
                ? info.state === 'ready' ? 'Signed in. Connect to use ChatGPT for editing.' : 'Codex is installed. Sign in with ChatGPT in your browser.'
                : !file ? 'A verified release is unavailable for this platform. You can still edit locally.'
                : !file.installed ? 'Download from OpenAI’s GitHub release and verify it before installation. Connecting your account is a separate step.'
                : 'Could not start Codex. Check again or keep editing locally.')}
            </p>}
            <div className="row wrap">
              {file && !file.installed && (
                <button className="btn primary" disabled={busy} onClick={install} data-testid="install-codex">
                  <Icon name="download" size={16} /> Install Codex
                </button>
              )}
              {installed && (
                <button className="btn primary" disabled={busy} onClick={connect} data-testid={info.state === 'ready' ? 'use-codex' : 'connect-chatgpt'}>
                  {busy && <Spinner />}{info.state === 'ready' ? 'Connect ChatGPT' : 'Sign in and connect'}
                </button>
              )}
              {!installed && info && (
                <button className="btn" onClick={() => run(() => reel.ai.vendorInstallPage('chatgpt'))} disabled={busy} data-testid="vendor-install-page-chatgpt">
                  <Icon name="external" size={15} /> Codex docs
                </button>
              )}
              {info?.state === 'ready' && <button className="btn ghost" onClick={signOut} disabled={busy} data-testid="sign-out-codex">Sign out</button>}
              <button className={info ? 'btn ghost' : 'btn'} disabled={busy} data-testid="check-codex" onClick={check}>
                {busy && !installed && <Spinner />}{info ? 'Check again' : 'Set up Codex'}
              </button>
            </div>
          </>
        )}
      </div>
      <p className="muted-sm" data-testid="without-ai">Local mode includes transcription, cuts, captions, editing notes and exports.</p>
    </div>
  )
}

const MODELS: Record<SpeechModel, { label: string; description: string }> = {
  'small.en': {
    label: 'Small · English',
    description: 'Our default for English. It can recognize difficult speech more accurately than Tiny.'
  },
  'tiny.en': {
    label: 'Tiny · English',
    description: 'The smallest download. It uses less memory and can miss more words than Small.'
  },
  base: {
    label: 'Base · Multilingual',
    description: 'Detects the spoken language. Uses less memory than multilingual Small.'
  },
  small: {
    label: 'Small · Multilingual',
    description: 'Detects the spoken language. Uses more memory than Base and can improve accuracy.'
  }
}

export function ModelDownload({ onReady, secondary }: { onReady?: () => void; secondary?: boolean }) {
  const [s, setS] = useState<ModelStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(false)
  useEffect(() => {
    live.current = true
    let revision = 0
    const refresh = () => {
      const request = ++revision
      void reel.model.status().then((m) => {
        if (live.current && request === revision) setS(m)
      }).catch((e) => { if (live.current && request === revision) setError(userMessage(e)) })
    }
    refresh()
    const off = reel.model.onProgress((m) => { revision++; setS(m) })
    const active = new Set<string>()
    const offJobs = reel.jobs.onEvent((event) => {
      if (event.type === 'status' && !active.has(event.jobId)) {
        active.add(event.jobId)
        refresh()
      } else if (['done', 'cancelled', 'error'].includes(event.type)) {
        active.delete(event.jobId)
        refresh()
      }
    })
    return () => { live.current = false; revision++; off(); offJobs() }
  }, [])

  async function select(value: string) {
    const choice = s?.choices?.find((c) => c.name === value)
    if (!choice || choice.name === s?.name) return
    setBusy(true)
    setError(null)
    try {
      const model = await reel.model.select(choice.name)
      if (live.current) setS(model)
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function download(repair = false) {
    setBusy(true)
    setError(null)
    try {
      const model = await reel.model.download(repair)
      setS(model)
      if (model.installed && live.current) onReady?.()
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }

  if (!s) return error ? <p className="banner error">{error}</p> : <Spinner />
  const failed = error ?? s.error
  const selected = s.choices?.find((c) => c.name === s.name)
  const locked = busy || s.downloading || s.editing
  return (
    <div className="stack">
      <div className="model-box" data-testid="model-details">
        <span className="model-icon"><Icon name="waveform" size={23} stroke={2} /></span>
        <div className="spacer">
          <h3>Whisper · {s.name}</h3>
          <p className="muted-sm">{s.downloading ? 'Downloading… ' + Math.round(s.pct) + '%' : s.installed ? 'Installed on this computer' : 'One-time download from Hugging Face'}</p>
        </div>
        {s.downloading ? (
          <button className="btn small" onClick={() => reel.model.cancel().catch((e) => setError(userMessage(e)))}>Pause</button>
        ) : s.installed && <Icon name="done" size={22} className="success" />}
        {!!s.choices?.length && (
          <div className="speech-control">
            <select className="filter" aria-label="Speech model" aria-describedby="model-description"
              data-testid="model-choice" disabled={locked} value={s.name} onChange={(e) => void select(e.target.value)}>
              {!selected && <option value={s.name} disabled>{s.name} · From your environment</option>}
              {s.choices.map((choice) => (
                <option key={choice.name} value={choice.name}>
                  {MODELS[choice.name].label} · {(choice.total / 1e6).toFixed(1)} MB{choice.installed ? ' · Installed' : ''}
                </option>
              ))}
            </select>
            <p className="muted-sm" id="model-description" aria-live="polite">
              {s.editing ? 'Finish your current edits to switch models.' : selected
                ? MODELS[selected.name].description : 'Your environment sets the current model.'}
            </p>
          </div>
        )}
        {s.downloading && <Progress pct={s.pct} label="Downloading speech model" />}
        <Details rows={{ Source: s.source, Folder: s.destination, Download: fileSize(s.total) }} />
      </div>
      {failed && <p className="banner error" role="alert">{failed}</p>}
      {!s.downloading && (!s.installed ? (
        <button className={secondary ? 'btn small self-start' : 'btn primary big'} data-testid="download-model" disabled={locked} onClick={() => download()}>
          {busy ? <Spinner /> : <Icon name="download" size={16} />}{s.pct > 0 ? 'Resume download' : 'Download speech model'}
        </button>
      ) : secondary ? (
        <button className="btn small self-start" data-testid="repair-model" onClick={() => download(true)} title="Download the speech model again" disabled={locked}>
          {busy && <Spinner />} Re-download
        </button>
      ) : onReady && <button className="btn primary big" onClick={onReady} disabled={busy} data-testid="model-next">Continue <Icon name="forward" /></button>)}
    </div>
  )
}
