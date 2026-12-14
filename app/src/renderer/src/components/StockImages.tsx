import { useState } from 'react'
import type { LibraryFile, PhotoSource, StockImage } from '../../../shared/api'
import { reel, userMessage } from '../api'
import { Icon } from './icons'
import { creditLabel, PHOTO_SOURCES, VISUAL_TERMS } from './PhotoCredits'
import { Modal, Spinner } from './ui'

const SOURCES: Record<PhotoSource, string> = {
  all: 'All sources',
  commons: 'Wikimedia Commons',
  flickr: 'Flickr',
  nasa: 'NASA',
  inaturalist: 'iNaturalist'
}

/** Choosing a source and typing are local. Only an explicit action starts a request. */
export function StockImages({ close, imported, place }: {
  close: () => void; imported: (file: LibraryFile) => void; place?: boolean
}) {
  const [query, setQuery] = useState('')
  const [source, setSource] = useState<PhotoSource>('all')
  const [matches, setMatches] = useState<StockImage[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const importing = !!busy && busy !== 'search' && busy !== 'google'

  async function search(google = false) {
    const q = query.trim()
    if (busy || !q || q.length > 100) return
    setBusy(google ? 'google' : 'search')
    setError('')
    try {
      if (google) {
        await reel.stock.googleImages(q)
      } else {
        setMatches(null)
        setMatches(await reel.stock.search(q, source))
      }
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(null)
    }
  }
  async function add(id: string) {
    if (busy) return
    setError('')
    setBusy(id)
    try {
      const file = await reel.stock.importImage(id)
      imported(file)
    } catch (e) {
      setError(userMessage(e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <Modal wide onClose={importing ? undefined : close} testid="stock-dialog">
      <div className="row">
        <h2>Find images</h2>
        <span className="spacer" />
        <button className="icon-btn" aria-label="Close" onClick={close} disabled={importing}><Icon name="x" /></button>
      </div>
      <p className="muted" id="stock-disclosure">
        Search sends your words to {source === 'all' ? PHOTO_SOURCES : SOURCES[source]} for image previews.
      </p>
      <form className="row stock-search" onSubmit={(e) => { e.preventDefault(); void search() }}>
        <input className="input" data-autofocus data-testid="stock-input" type="text" placeholder="Search for a subject" maxLength={100}
          aria-label="Search for images" aria-describedby="stock-disclosure" value={query} disabled={!!busy}
          onChange={(e) => { setQuery(e.target.value); setMatches(null); setError('') }} />
        <select className="filter" data-testid="stock-source" aria-label="Image source" disabled={!!busy}
          value={source} onChange={(e) => { setSource(e.target.value as PhotoSource); setMatches(null); setError('') }}>
          {Object.entries(SOURCES).map(([key, label]) =>
            <option key={key} value={key}>{label}{key === 'commons' && ' · CC0'}</option>
          )}
        </select>
        <button className="btn primary" type="submit" data-testid="stock-search" disabled={!query.trim() || !!busy}>
          {busy === 'search' ? <Spinner /> : <Icon name="search" size={16} />} Search
        </button>
      </form>
      <div className="stock-browser row">
        <button className="link" onClick={() => search(true)} disabled={!query.trim() || !!busy} data-testid="stock-google">
          {busy === 'google' ? <Spinner /> : <Icon name="external" size={14} />} Google Images
        </button>
        <p className="muted-sm">Open this search in your browser. Only save images you have permission to use.</p>
      </div>
      {error && <p className="banner error" role="alert">{error}</p>}
      {matches && (matches.length ? (
        <div className="stock-results">
          {matches.map((m) => <article key={m.id} className="stock-file" data-testid="stock-result">
            <img alt={m.title} src={m.thumbnail} loading="lazy" />
            <strong className="ellipsis" title={m.title}>{m.title}</strong>
            <span className="ellipsis muted-sm" title={m.author}>{m.author || 'Unknown creator'}</span>
            <span className="stock-license">{creditLabel(m)}</span>
            <div className="row">
              <button className="btn small ghost" title={m.source} disabled={!!busy} onClick={() => reel.stock.openSource(m.id).catch((e) => setError(userMessage(e)))}>
                <Icon name="external" size={13} /> Source
              </button>
              <button className="btn small" data-testid="stock-import" onClick={() => add(m.id)} disabled={!!busy}>
                {busy === m.id ? <Spinner /> : <Icon name="download" size={13} />}{place ? 'Import & use' : 'Import'}
              </button>
            </div>
          </article>)}
        </div>
      ) : <p role="status" className="muted">No images found. Try another subject or source.</p>)}
      <p className="stock-terms muted-sm">{VISUAL_TERMS} Check the source before sharing. Exports include a credit file for imported visuals used in your reel.</p>
    </Modal>
  )
}
