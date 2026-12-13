import { useEffect, useRef, useState } from 'react'
import type { ScriptResult } from '../../../shared/api'
import { reel, userMessage } from '../api'
import type { Go } from '../nav'
import { Confirm, Modal, Spinner } from '../components/ui'
import { Icon } from '../components/icons'
import { useNotify } from '../App'
import { useEditingProvider } from '../components/provider'

// Keep a draft through navigation without writing the script or idea into browser storage.
let draft = { workspace: '', idea: '', result: null as ScriptResult | null }
const TEMPLATES = [
  {
    title: 'Tell a story', icon: 'film', description: 'Set the scene, reveal the turn and land the ending.',
    hook: 'I almost [decision]. Then [what changed].',
    lines: ['[Where were you, and what did you expect?]', '[Describe the moment things changed.]', '[What will you do differently next time?]']
  },
  {
    title: 'Teach a skill', icon: 'list', description: 'Walk someone through three steps they can repeat.',
    hook: 'Here’s how to [result] in three steps.',
    lines: ['First, [show the setup].', 'Next, [demonstrate the key move].', 'Finally, [show the result and one thing to check].']
  },
  {
    title: 'Share a review', icon: 'comment', description: 'Describe what worked and who it’s for.',
    hook: 'I tried [thing] for [time]. Was it worth it?',
    lines: ['[What were you hoping to solve?]', '[Show one strength and one drawback.]', 'I’d recommend it to [who] because [why].']
  }
] as const
const count = (text: string) => text.trim().split(/\s+/).filter(Boolean).length

export function Script({ go, workspace }: { go: Go; workspace: string }) {
  const notify = useNotify()
  const service = useEditingProvider()
  const [idea, setIdea] = useState(draft.workspace === workspace ? draft.idea : '')
  const [reset, setReset] = useState(false)
  const output = useRef<HTMLElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ScriptResult | null>(draft.workspace === workspace ? draft.result : null)
  const [read, setRead] = useState(false)
  useEffect(() => { draft = { workspace, idea, result } }, [workspace, idea, result])
  const showDraft = (value: ScriptResult) => {
    setResult(value)
    requestAnimationFrame(() => {
      output.current?.scrollIntoView({ block: 'start' })
      output.current?.querySelector('textarea')?.focus({ preventScroll: true })
    })
  }

  const write = async () => {
    setBusy(true)
    setError(null)
    try {
      showDraft(await reel.script.write(idea))
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const copy = async (t: string) => {
    try { await reel.app.copyText(t); notify('Copied.') }
    catch (e) { notify(userMessage(e), 'error') }
  }
  const speech = result ? [result.hook, result.script].filter(Boolean).join('\n\n') : ''
  const words = count(speech)

  return (
    <div className="page narrow">
      <div className="page-head">
        <div>
          <h1>Write a script</h1>
          <p className="muted">{service ? service === 'Claude API'
            ? 'Send your idea to the Claude API for a first draft. Anthropic API charges apply.'
            : 'Send an idea to ChatGPT for a hook and a first draft.' : 'Turn an idea into a local outline, then rehearse it at your own pace.'}</p>
        </div>
        {result && <button className="btn small" disabled={busy} onClick={() => setReset(true)}><Icon name="plus" size={15} /> New draft</button>}
      </div>
      <div className="panel stack">
        <label htmlFor="script-idea"><h2>Your idea</h2></label>
        <textarea className="textarea" id="script-idea" placeholder="What is your video about?" value={idea} onChange={(e) => setIdea(e.target.value)} disabled={busy} />
        <div className="row wrap">
          <button className="btn primary" onClick={write} disabled={!idea.trim() || busy} data-testid="write-script">
            {busy ? <Spinner /> : <Icon name={service ? 'sparkles' : 'script'} size={16} />}
            {result ? 'Replace draft' : service ? 'Write my script' : 'Build outline'}
          </button>
          {!result && <button className="btn" onClick={() => showDraft({ hook: '', script: idea, onScreenText: [] })} disabled={busy}>Write manually</button>}
          <span className="spacer" />
          <span className="muted-sm">Draft stays in this session</span>
        </div>
        {error && <div className="banner error" role="alert">{error}</div>}
      </div>
      {!result && (
        <section className="script-starters">
          <h2>Start from a template</h2>
          <p className="muted-sm">Choose a structure and replace the prompts in brackets. Templates work offline.</p>
          <div className="home-quick">
            {TEMPLATES.map((item) => <button key={item.title} disabled={busy}
              onClick={() => showDraft({ hook: item.hook, script: [idea.trim(), ...item.lines].filter(Boolean).join('\n\n'), onScreenText: [] })}>
              <Icon name={item.icon} size={21} />
              <strong>{item.title}</strong>
              <span>{item.description}</span>
              <Icon name="upRight" size={15} />
            </button>)}
          </div>
        </section>
      )}
      {result && (
        <section ref={output} className="panel stack script-output">
          {(['hook', 'script'] as const).map((key) => (
            <div key={key} className="stack">
              <div className="row">
                <h2 id={'script-' + key}>{key === 'hook' ? 'Hook' : 'What to say'}</h2>
                <span className="spacer" />
                <button className="btn small ghost" disabled={!result[key]} onClick={() => copy(result[key])}>Copy</button>
              </div>
              <textarea className="textarea" aria-labelledby={'script-' + key} rows={key === 'hook' ? 2 : 6}
                value={result[key]} onChange={(e) => setResult({ ...result, [key]: e.target.value })} />
            </div>
          ))}
          {result.onScreenText.length > 0 && (
            <div className="stack">
              <h3>Words on screen</h3>
              <ul>{result.onScreenText.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </div>
          )}
          <div className="row wrap">
            <button className="btn primary" onClick={() => setRead(true)} disabled={!words} data-testid="rehearse">
              <Icon name="play" size={16} /> Rehearse
            </button>
            <button className="btn" onClick={() => copy(speech)} disabled={!words}>Copy script</button>
            <span className="muted-sm">{words} words · ~{Math.ceil(words * 60 / 140)} sec</span>
            <span className="spacer" />
            <button className="link" onClick={() => go({ name: 'new' })}>Add my video</button>
          </div>
        </section>
      )}
      {reset && <Confirm title="Start a new draft?" body="This clears your idea and script from this session. Copy any text you want to keep first."
        yes="Clear draft" no="Keep editing" danger onNo={() => setReset(false)}
        onYes={() => { setReset(false); setIdea(''); setResult(null); setError(null) }} />}
      {read && <Rehearsal text={speech} close={() => setRead(false)} />}
    </div>
  )
}

/** User-initiated scrolling at a selected reading pace. */
function Rehearsal({ text, close }: { text: string; close: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [pace, setPace] = useState(140)
  const [playing, setPlaying] = useState(false)
  const seconds = count(text) * 60 / pace
  useEffect(() => {
    const el = box.current
    if (!playing || !el) return
    const distance = el.scrollHeight - el.clientHeight
    const offset = el.scrollTop >= distance - 1 ? 0 : el.scrollTop
    const start = performance.now()
    let handle = requestAnimationFrame(step)
    function step(now: number) {
      const top = offset + (now - start) * distance / (seconds * 1000)
      el!.scrollTop = top
      if (top >= distance) setPlaying(false)
      else handle = requestAnimationFrame(step)
    }
    return () => cancelAnimationFrame(handle)
  }, [playing, seconds])
  return (
    <Modal wide onClose={close} testid="rehearsal">
      <div className="row"><h2>Rehearse</h2><span className="spacer" /><button className="icon-btn" aria-label="Close" onClick={close}><Icon name="x" /></button></div>
      <div className="prompt-scroll" ref={box} onWheel={() => setPlaying(false)} tabIndex={0} onKeyDown={() => setPlaying(false)}>{text}</div>
      <div className="row">
        <button className="btn primary" data-autofocus onClick={() => setPlaying(!playing)}>
          <Icon name={playing ? 'pause' : 'play'} size={15} /> {playing ? 'Pause' : 'Start'}
        </button>
        <button className="btn" onClick={() => { setPlaying(false); if (box.current) box.current.scrollTop = 0 }}>Reset</button>
        <span className="spacer" />
        <select className="filter" aria-label="Reading pace" value={pace} onChange={(e) => setPace(Number(e.target.value))}>
          {[100, 120, 140, 160, 180].map((n) => <option value={n} key={n}>{n} words/min</option>)}
        </select>
      </div>
    </Modal>
  )
}
