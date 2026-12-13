import { useEffect, useState } from 'react'
import type { Go } from '../nav'
import { PickFiles, Spinner, useFileDrop } from '../components/ui'
import { ModelDownload } from '../components/connect'
import { Icon } from '../components/icons'
import { reel } from '../api'
import { useChatGPT, useNotify } from '../App'
import { DemoButton } from './Home'
import { createFromFiles, VIDEO_TYPES } from './create'

export function NewVideo({ go }: { go: Go }) {
  const notify = useNotify()
  const connected = useChatGPT()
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
    await createFromFiles(paths, go, notify, setError)
    setBusy(false)
  }
  const drop = useFileDrop(start)
  return (
    <div className="page new-page">
      <div className="page-head">
        <div>
          <h1>New video</h1>
          <p className="muted">Choose one or more takes for your first cut.</p>
        </div>
        <DemoButton go={go} />
      </div>
      <div className={`drop${drop.over ? ' over' : ''}`} {...drop.props} data-testid="drop-zone">
        <div className="drop-icon">{busy ? <Spinner /> : <Icon name="import" size={30} />}</div>
        <h2>Drop your video here</h2>
        <p className="muted">MP4, MOV, M4V, MKV, WebM, AVI or MTS</p>
        <PickFiles className="btn primary big" label="Choose video" accept={VIDEO_TYPES} onFiles={start} disabled={busy} />
        <p className="drop-scope">
          <Icon name={connected ? 'sparkles' : 'lock'} size={14} />
          {connected ? 'ChatGPT can use your transcript and edit details' : 'Processed on this computer'}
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
