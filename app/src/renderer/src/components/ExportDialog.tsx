import { useEffect, useState } from 'react'
import type { ExportResult } from '../../../shared/api'
import { reel, userMessage } from '../api'
import { Icon } from './icons'
import { FOLDER_APP, Modal, Spinner } from './ui'
import { SendToPhone } from './SendToPhone'

export function ExportDialog({
  result, phoneFirst, onClose, onSaveCaption, hashtags
}: {
  result: 'busy' | ExportResult
  phoneFirst?: boolean
  onClose: () => void
  onSaveCaption?: (text: string) => Promise<boolean>
  hashtags?: string[]
}) {
  const [opened, setOpened] = useState(false)
  const [phone, setPhone] = useState(!!phoneFirst)
  const [caption, setCaption] = useState('')
  const [saved, setSaved] = useState('')
  const [saving, setSaving] = useState(false)
  const tags = (hashtags ?? []).map((h) => h.trim()).filter(Boolean).map((h) => h.startsWith('#') ? h : '#' + h).join(' ')
  const composed = [caption, tags].filter(Boolean).join('\n\n')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (result === 'busy') return
    // The text file combines caption and hashtags. Edit only the caption when updating the
    // current project so the next export never duplicates its separately stored hashtags.
    const text = (tags && result.caption.endsWith(tags)) ? result.caption.slice(0, -tags.length).trimEnd() : result.caption
    setCaption(text)
    setSaved(text)
  }, [result, tags])

  if (result === 'busy') return (
    <Modal key="busy" testid="export-dialog">
      <h2>Exporting your reel</h2>
      <div className="row" role="status"><Spinner /> Saving your files…</div>
    </Modal>
  )
  if (phone) return (
    <Modal key="phone" onClose={onClose} wide testid="export-dialog" labelledBy="phone-title">
      <SendToPhone hasCredits={!!result.creditsFile} video={result.video} caption={composed} onBack={() => setPhone(false)} />
    </Modal>
  )

  const show = async (path: string) => {
    try {
      await reel.app.openFolder(path)
      setOpened(true)
    } catch (e) {
      setError(userMessage(e))
    }
  }
  return (
    <Modal onClose={onClose} wide testid="export-dialog">
      <div className="export-head">
        {result.cover && <img className="cover-img" src={'reel-media://f/' + encodeURIComponent(result.cover)} alt="Exported cover" />}
        <div className="stack">
          <div className="row">
            <Icon name="done" className="success" size={22} />
            <h2 data-testid="export-saved">Saved to your computer</h2>
          </div>
          <div>
            <p className="muted-sm" title={result.folder}>Library › Finished videos</p>
            <p className="ellipsis file-name" data-testid="export-name" title={result.video}>{result.video.split(/[\\/]/).pop()}</p>
          </div>
          <div className="row wrap">
            <button className="btn small" onClick={() => show(result.video)} data-testid="show-in-folder">
              <Icon name="folder" size={15} /> Show in {FOLDER_APP}
            </button>
            {(['srt', 'vtt'] as const).map((format) => result[format] && (
              <button key={format} className="btn small" onClick={() => show(result[format]!)} data-testid={'show-' + format}
                title={'Show ' + format.toUpperCase() + ' subtitle file in ' + FOLDER_APP}>
                <Icon name="captions" size={15} /> {format.toUpperCase()}
              </button>
            ))}
            {result.captionFile && <button className="btn small" onClick={() => show(result.captionFile)} title="Show post text" data-testid="show-caption-file"><Icon name="script" size={15} /> TXT</button>}
            {result.cover && <button className="btn small" onClick={() => show(result.cover!)} title="Show cover image"><Icon name="image" size={15} /> Cover</button>}
          </div>
          {opened && <p className="muted-sm" data-testid="opened" role="status">Opened in {FOLDER_APP}.</p>}
        </div>
      </div>
      {result.creditsFile && <div className="row export-credits">
        <button className="btn small" data-testid="show-credits" onClick={() => show(result.creditsFile!)} title={'Show visual credits in ' + FOLDER_APP}>
          <Icon name="script" size={15} /> Credits
        </button>
        <p className="muted-sm">Visual credits are in a separate file. Check usage terms and add any required credit to your post.</p>
      </div>}
      <div className="stack export-caption">
        <div className="row">
          <label className="field-label" htmlFor="export-caption">Post caption</label>
          <span className="spacer" />
          <button className="btn small ghost" disabled={!composed.trim()} data-testid="copy-caption" onClick={async () => {
            try {
              await reel.app.copyText(composed)
              setCopied(true)
            } catch (e) { setError(userMessage(e)) }
          }}>
            <Icon name={copied ? 'check' : 'copy'} size={15} /> {copied ? 'Copied' : 'Copy caption'}
          </button>
        </div>
        <textarea id="export-caption" className="textarea" value={caption} placeholder="Write a short description to paste into your post."
          onChange={(e) => { setCaption(e.target.value); setCopied(false) }}
          disabled={saving} data-testid="export-caption" />
        {tags && <p className="muted-sm export-tags">{tags}</p>}
        {composed !== result.caption && <p className="muted-sm">Copy and phone transfer use this text. The exported TXT file keeps the original.</p>}
        {onSaveCaption && caption !== saved && (
          <button className="btn small self-start" disabled={saving} onClick={async () => {
            setSaving(true)
            try {
              if (await onSaveCaption(caption)) setSaved(caption)
            } finally { setSaving(false) }
          }} data-testid="save-export-caption">{saving && <Spinner />} Save caption to project</button>
        )}
      </div>
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="phone-transfer">
        <p className="muted-sm">Phone transfer starts a temporary link on your local network.</p>
        <div className="row">
          <button className="btn" onClick={() => setPhone(true)} data-testid="send-to-phone">
            <Icon name="phone" size={16} /> Send to my phone
          </button>
          <a className="btn" href="https://www.instagram.com/" target="_blank" rel="noreferrer" data-testid="open-instagram">
            <Icon name="instagram" size={16} /> Open Instagram
          </a>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose} data-autofocus>Done</button>
        </div>
      </div>
    </Modal>
  )
}
