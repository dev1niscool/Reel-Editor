import { useEffect, useState } from 'react'
import type { ComponentInfo, UpdateStatus } from '../../../shared/api'
import { niceDate, reel, userMessage } from '../api'
import { Icon } from './icons'
import { Spinner } from './ui'

const RELEASE_API = 'https://api.github.com/repos/dev1niscool/Reel-Editor/releases/latest'

export function fileSize(bytes: number) {
  const display = bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : (bytes / 1e6).toFixed(1) + ' MB'
  return display + ' (' + bytes.toLocaleString() + ' bytes)'
}

export function Details({ rows }: { rows: Record<string, string> }) {
  return (
    <dl className="source-details">
      {Object.entries(rows).map(([label, value]) => value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  )
}

/** Local metadata only. The main process owns scheduled checks and defaults them off. */
export function Software({ version }: { version: string }) {
  const [components, setComponents] = useState<ComponentInfo[]>([])
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const installed = () => reel.app.components().then(setComponents).catch((e) => setError(userMessage(e)))
    void installed()
    const offModel = reel.model.onProgress((model) => { if (!model.downloading) void installed() })
    const refresh = () => reel.update.status().then(setStatus).catch((e) => setError(userMessage(e)))
    void refresh()
    const offUpdate = reel.update.onChange(() => { void refresh() })
    return () => { offUpdate(); offModel() }
  }, [])
  const check = async (enabled?: boolean) => {
    setBusy(true)
    setError('')
    try {
      setStatus(await (enabled === undefined ? reel.update.check() : reel.update.setEnabled(enabled)))
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const notice = status?.notice
  return (
    <section className="panel stack software" data-testid="software">
      <div className="row"><h2>Software &amp; sources</h2><span className="spacer" /><span className="muted-sm">Reel Editor {version}</span></div>
      <p className="muted">Release checks ask GitHub for the latest public version. They never send project files or install updates.</p>
      <Details rows={{ 'Checks': RELEASE_API }} />
      <div className="row wrap">
        <label className="toggle">
          <input type="checkbox" disabled={busy || !status} checked={status?.enabled ?? false}
            onChange={(e) => void check(e.target.checked)} data-testid="check-updates" /> Check automatically
        </label>
        <span className="spacer" />
        <button className="btn small" disabled={busy} onClick={() => check()} data-testid="check-now">
          {busy && <Spinner />} Check now
        </button>
      </div>
      {error || status?.error
        ? <p className="banner error" role="alert">{error || status?.error}</p>
        : status?.checkedAt && <p className="muted-sm" role="status">Last checked {niceDate(new Date(status.checkedAt).toISOString())}</p>}
      {notice && (
        <div className="stack release" data-testid="update-notice">
          <h3>Reel Editor {notice.version} is available</h3>
          <Details rows={{ 'Release': notice.url }} />
          <div className="row">
            <button className="btn small" onClick={() => reel.update.open(notice.url).catch((e) => setError(userMessage(e)))}>
              <Icon name="external" size={14} /> View release
            </button>
            <button className="btn small ghost" onClick={async () => {
              try {
                await reel.update.dismiss(notice.version)
                setStatus(await reel.update.status())
              } catch (e) { setError(userMessage(e)) }
            }}>Dismiss</button>
          </div>
        </div>
      )}
      <details className="components" data-testid="components">
        <summary>Installed components</summary>
        {components.map((component) => <div key={component.name + component.destination}>
          <h3>{component.name} {component.version}</h3>
          <Details rows={{ Source: component.source, Location: component.destination }} />
        </div>)}
        {!components.length && <p className="muted-sm">No component information available.</p>}
      </details>
    </section>
  )
}
