import { useEffect, useState } from 'react'
import type { LibraryFile, SongResult } from '../../../shared/api'
import { errorCode, reel, userMessage } from '../api'
import { Details } from './Software'
import { Icon } from './icons'
import { timecode } from './Timeline'
import { Modal, Progress, Spinner } from './ui'

const KIND = { topic: 'Topic channel', audio: 'Audio', video: 'Music video', other: 'Video' }

/** No remote embeds, autocomplete or automatic previews. Each request starts with a user action. */
export function FindMusic({ folder, close, imported }: {
  folder: string; close: () => void; imported: (file: LibraryFile) => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SongResult[] | null>(null)
  const [busy, setBusy] = useState<'search' | 'download' | null>(null)
  const [progress, setProgress] = useState({ pct: 0, message: '' })
  const [error, setError] = useState('')
  const [stopping, setStopping] = useState(false)
  const [song, setSong] = useState<SongResult | null>(null)
  useEffect(() => reel.music.onProgress(setProgress), [])

  const execute = async (choice?: SongResult) => {
    if (busy || (!choice && !query.trim())) return
    setSong(choice ?? null)
    setBusy(choice ? 'download' : 'search')
    setProgress({ pct: 0, message: choice ? 'Starting import…' : 'Searching YouTube…' })
    setError('')
    try {
      if (choice) imported(await reel.music.importTrack(choice.id))
      else {
        setResults(null)
        setResults(await reel.music.search(query.trim()))
      }
    } catch (e) {
      if (errorCode(e) !== 'CANCELLED') setError(userMessage(e))
    } finally {
      setBusy(null)
      setStopping(false)
    }
  }

  const cancel = async () => {
    setStopping(true)
    try { await reel.music.cancel() }
    catch (e) { setError(userMessage(e)); setStopping(false) }
  }

  return (
    <Modal wide onClose={busy ? undefined : close} testid="music-dialog">
      <div className="row">
        <h2>Find music</h2>
        <span className="spacer" />
        <button className="icon-btn" aria-label="Close" onClick={close} disabled={!!busy}><Icon name="x" /></button>
      </div>
      <p className="muted">Search sends your words or link to YouTube through yt-dlp. Imports can use the bundled Deno runtime on this computer. No sign-in needed.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void execute() }}>
        <input className="input" data-autofocus data-testid="music-query" type="text" placeholder="Song, artist or YouTube video link"
          aria-label="Song, artist or YouTube video link" value={query} onChange={(e) => setQuery(e.target.value)} disabled={!!busy} />
        <button className="btn primary" type="submit" data-testid="music-search" disabled={!query.trim() || !!busy}>
          {busy === 'search' ? <Spinner /> : <Icon name="search" size={16} />} Search
        </button>
      </form>
      {error && <p className="banner error" role="alert">{error}</p>}
      {busy ? (
        <div className="stack song-progress" data-testid="music-progress">
          {song && <strong className="ellipsis">{song.title}</strong>}
          <div className="row">
            <Spinner /><span className="muted" role="status">{stopping ? 'Stopping…' : progress.message}</span>
            <span className="spacer" />
            <button className="btn small" data-testid="music-cancel" disabled={stopping} onClick={cancel}>Cancel</button>
          </div>
          {progress.pct > 0 && <Progress pct={progress.pct} label="Importing music" />}
        </div>
      ) : results && (results.length ? (
        <div className="song-results">
          {results.map((item) => (
            <div className="song-result" key={item.id} data-testid="music-result">
              <div className="song-info">
                <strong className="ellipsis" title={item.title}>{item.title}</strong>
                <span className="ellipsis muted-sm" title={item.artist}>{[item.artist, KIND[item.kind], item.duration > 0 ? timecode(item.duration) : ''].filter(Boolean).join(' · ')}</span>
                <button className="link" title={item.source} onClick={() => reel.music.openSource(item.id).catch((e) => setError(userMessage(e)))}>
                  Open on YouTube <Icon name="external" size={12} />
                </button>
              </div>
              <button className="btn small" data-testid="music-import" onClick={() => execute(item)}>
                <Icon name="download" size={14} /> Import
              </button>
            </div>
          ))}
        </div>
      ) : <p role="status" className="muted">No songs found. Try the title and artist, or paste a video link.</p>)}
      <div className="stack song-details">
        <Details rows={{ ...(busy && song ? { Source: song.source } : {}), 'Save to': folder || 'Library/Music' }} />
        <p className="muted-sm">Only download tracks you’re allowed to save and use. YouTube’s terms apply.</p>
      </div>
    </Modal>
  )
}
