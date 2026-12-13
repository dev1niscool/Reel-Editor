import { useEffect, useState } from 'react'
import type { StyleRule } from '../../../shared/api'
import { reel, userMessage } from '../api'
import { useNotify } from '../App'
import { useEditingProvider } from '../components/provider'
import { Icon } from '../components/icons'
import { Confirm, Spinner } from '../components/ui'

const EXAMPLES = ['Always use yellow captions', 'Always tighten pauses', 'Always remove music']

export function MyStyle() {
  const notify = useNotify()
  const service = useEditingProvider()
  const [rules, setRules] = useState<StyleRule[] | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<StyleRule | null>(null)
  const load = () => reel.style.rules().then(setRules)
  useEffect(() => { void load().catch((e) => notify(userMessage(e), 'error')) }, [notify])
  const save = async () => {
    if (!draft.trim() || busy) return
    setBusy(true)
    try {
      await reel.style.add(draft.trim())
      setDraft('')
      await load()
    } catch (e) {
      notify(userMessage(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page narrow">
      <div className="page-head">
        <div><h1>My style</h1><p className="muted">Save instructions for the first cut of future videos.</p></div>
      </div>
      <section className="panel stack">
        <h2>New rule</h2>
        <p className="muted">{service
          ? service + ' receives your saved rules to guide edits while it’s connected.'
          : 'Local mode recognizes simple editing instructions. Start with one of the examples below.'}</p>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <input className="input" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="New style rule"
            placeholder="Always use large captions" maxLength={240} disabled={busy} data-testid="style-input" />
          <button className="btn primary" disabled={busy || !draft.trim()} data-testid="style-add">
            {busy ? <Spinner /> : <Icon name="plus" size={17} />} Save rule
          </button>
        </form>
        <div className="row wrap suggestions">
          {EXAMPLES.map((s) => <button key={s} onClick={() => setDraft(s)}>{s}</button>)}
        </div>
      </section>
      <h2 className="start-title">Saved rules</h2>
      {!rules ? <Spinner /> : rules.length === 0 ? (
        <div className="empty-rules">
          <Icon name="sliders" size={28} />
          <p>No saved rules</p>
          <span className="muted-sm">Your next video will use the default settings.</span>
        </div>
      ) : (
        <div className="list">
          {rules.map((r) => (
            <div key={r.id} className="list-item">
              <Icon name="done" className="success" /><span className="spacer">{r.text}</span>
              <button className="btn small ghost danger" onClick={() => setRemoving(r)}>Remove</button>
            </div>
          ))}
        </div>
      )}
      {removing && <Confirm title="Remove this rule?" body={removing.text} yes="Remove" no="Keep rule" danger
        onNo={() => setRemoving(null)} onYes={async () => {
          try { await reel.style.remove(removing.id); await load() }
          catch (e) { notify(userMessage(e), 'error') }
          setRemoving(null)
        }} />}
    </div>
  )
}
