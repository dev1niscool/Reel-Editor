import { useEffect, useState } from 'react'
import type { FirstCut } from '../../../shared/api'
import type { Go } from '../nav'
import { PickFiles, Spinner, useFileDrop } from '../components/ui'
import { ModelDownload } from '../components/connect'
import { Icon } from '../components/icons'
import { reel } from '../api'
import { AutomaticVisuals, useVideoImport } from '../App'
import { useEditingProvider } from '../components/provider'
import { DemoButton } from './Home'
import { VIDEO_TYPES } from './create'

const styles = [
  { id:'natural', name:'Natural', detail:'Longer breaths, sentence case', clips:[9,11,12] },
  { id:'story', name:'Story', detail:'Steady pace, short captions', clips:[6,9,5,8] },
  { id:'punchy', name:'Punchy', detail:'Tight cuts, animated words', clips:[5,3,5,3,4,3] }
] as const

export function NewVideo({ go, firstCut, setFirstCut }: {
  go: Go; firstCut: FirstCut; setFirstCut: (next: FirstCut) => void
}) {
  const { startVideo } = useVideoImport()
  const service = useEditingProvider()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    void reel.model.status().then((m) => setMissing(!m.installed)).catch(() => {})
    return reel.model.onProgress((m) => setMissing(!m.installed))
  }, [])

  const start = async (paths: string[]) => {
    if (busy) return
    setBusy(true)
    setError(null)
    await startVideo(paths, setError)
    setBusy(false)
  }
  const drop = useFileDrop(start)
  return (
    <div className="page new-page">
      <div className="page-head">
        <div>
          <h1>New video</h1>
          <p className="muted">Choose a starting style, then add one or more takes.</p>
        </div>
        <DemoButton go={go} />
      </div>
      <fieldset className="cut-direction" disabled={busy}>
        <legend>First cut</legend>
        <div className="cut-styles">
          {styles.map(({id, name, detail, clips}) =>
            <label key={id} className="cut-style">
              <input data-testid={'cut-style-'+id} type="radio" name="first-cut" value={id} checked={firstCut.style === id}
                onChange={() => setFirstCut({ ...firstCut, style:id })} />
              <span className="cut-name">{name}</span>
              <span className="clip-symbol" aria-hidden="true">
                {clips.map((weight,i) => <i key={i} style={{flexGrow:weight}} />)}
              </span>
              <span className="cut-detail">{detail}</span>
            </label>
          )}
        </div>
        <label className="toggle score-match">
          <input type="checkbox" checked={firstCut.score} data-testid="match-score"
            onChange={e => setFirstCut({ ...firstCut, score:e.target.checked })} />
          <span>Match an original score <small>Choose from three included tracks using pace and topic.</small></span>
        </label>
        <AutomaticVisuals />
      </fieldset>
      <div className={`drop${drop.over ? ' over' : ''}`} {...drop.props} data-testid="drop-zone">
        <div className="drop-icon">{busy ? <Spinner /> : <Icon name="import" size={30} />}</div>
        <h2>Drop your video here</h2>
        <p className="muted">MP4, MOV, M4V, MKV, WebM, AVI or MTS</p>
        <PickFiles className="btn primary big" label="Choose video" accept={VIDEO_TYPES} onFiles={start} disabled={busy} />
        <p className="drop-scope">
          <Icon name={service ? 'sparkles' : 'lock'} size={14} />
          {service ? service + ' can use your transcript and edit details' : 'Processed on this computer'}
        </p>
      </div>
      {error && <div className="banner error" role="alert" data-testid="new-error">{error}</div>}
      {missing && (
        <div className="stack import-model">
          <p className="muted">Download the speech model to transcribe your own footage.</p>
          <ModelDownload secondary />
        </div>
      )}
      <div className="row import-script">
        <Icon name="script" /><button className="link" onClick={() => go({ name: 'script' })}>I want help writing a script first</button>
      </div>
    </div>
  )
}
