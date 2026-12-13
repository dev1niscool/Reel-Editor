import { useEffect, useState } from 'react'
import { ConnectAI, ModelDownload } from '../components/connect'
import { Icon } from '../components/icons'
import { reel } from '../api'

const CHAPTERS = ['Welcome', 'Speech model', 'Editing mode']

export function FirstRun({ onDone }: { onDone: () => void; platform?: string }) {
  const [step, setStep] = useState(0)
  const [more, setMore] = useState(false)
  const [modelReady, setModelReady] = useState(false)
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    void reel.model.status().then((m) => setModelReady(m.installed)).catch(() => {})
    void reel.ai.active().then((p) => setConnected(p.connected && p.id === 'codex-cli')).catch(() => {})
    const offModel = reel.model.onProgress((m) => setModelReady(m.installed))
    const offProvider = reel.ai.onChange((p) => setConnected(p.connected && p.id === 'codex-cli'))
    return () => { offModel(); offProvider() }
  }, [])

  return (
    <main className="first">
      <section className="first-setup">
        <div className="brand"><span aria-hidden className="brand-mark" />Reel Editor</div>
        <div className="first-body" key={step + String(more)}>
          {step === 0 && (
            <>
              <h1>Welcome to <br />Reel Editor<span>.</span></h1>
              <p className="lead">Turn a talking-head video into a vertical reel. Cut by editing the transcript, style the captions and export on your computer.</p>
              <div className="first-actions">
                <button className="btn primary big" onClick={() => setStep(1)} data-testid="get-started">Get started <Icon name="forward" /></button>
                <p className="muted-sm row"><Icon name="lock" size={15} /> Local by default. No account required.</p>
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <h1 className="compact-title" data-testid="model-heading">{modelReady ? 'Ready to listen' : 'Transcribe locally'}</h1>
              <p className="lead model-lead">Whisper turns speech into timed words for cuts and captions on this computer.</p>
              <ModelDownload onReady={() => setStep(2)} />
              {!modelReady && (
                <div className="first-later">
                  <button className="link" onClick={() => setStep(2)} data-testid="later">Set up later</button>
                  <span className="muted-sm">You can edit the sample without it.</span>
                </div>
              )}
            </>
          )}
          {step === 2 && !more && (
            <>
              <h1 className="compact-title">{connected ? 'ChatGPT is on' : 'Edit in local mode'}</h1>
              <p className="lead">{connected
                ? 'Your ChatGPT connection is active. Manage what you share or disconnect in Settings.'
                : 'Edit with short instructions like “Tighten pauses” or “Yellow captions”. You can also cut words and adjust the look by hand.'}</p>
              <div className="first-actions">
                <button className="btn primary big" onClick={onDone} data-testid="skip">
                  {connected ? 'Continue' : 'Continue locally'} <Icon name="forward" />
                </button>
                <button className="link" onClick={() => setMore(true)} data-testid="first-connect">
                  {connected ? 'Manage connection' : 'Explore optional ChatGPT editing'}
                </button>
              </div>
            </>
          )}
          {step === 2 && more && (
            <>
              <button className="back" onClick={() => setMore(false)}><Icon name="back" size={15} /> Editing mode</button>
              <ConnectAI onConnected={onDone} />
              <button className="btn" onClick={onDone} data-testid="skip">Continue</button>
            </>
          )}
        </div>
        <div className="steps" aria-label={'Step ' + (step + 1) + ' of 3'}>
          {CHAPTERS.map((label, i) => <span key={label} className={i <= step ? 'on' : ''} />)}
          <p className="eyebrow">0{step + 1} / 03</p>
        </div>
      </section>
      <div className="first-art" aria-hidden>
        <div className="frame-edges"><i /><i /><i /><i /></div>
        <div className="art-format"><i /> 9 ∶ 16</div>
        <div className="art-copy"><span>Find your</span><br /><em>rhythm.</em></div>
        <div className="art-track">
          <div className="art-ruler" />
          <div className="art-clips"><i /><i /><i /></div>
          <div className="art-signal">
            {Array.from({ length: 110 }, (_, i) => (
              <i key={i} style={{ height: (6 + 80 * Math.abs(Math.cos(i / 6) * Math.sin(i * 8.3))) + '%' }} />
            ))}
          </div>
          <span className="art-needle" />
        </div>
      </div>
    </main>
  )
}
