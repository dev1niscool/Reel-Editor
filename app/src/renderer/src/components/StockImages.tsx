import { useState } from 'react'
import type { LibraryFile, StockImage } from '../../../shared/api'
import { reel, userMessage } from '../api'
import { Icon } from './icons'
import { Modal, Spinner } from './ui'

/** This dialog starts empty. The only network requests follow an explicit search, source or import action. */
export function StockImages({ close, imported, place }: {
  close: () => void; imported: (file: LibraryFile) => void; place?: boolean
}) {
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<StockImage[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  async function search() {
    const q = query.trim()
    if (busy || !q || q.length > 100) return
    setBusy('search')
    setMatches(null)
    setError('')
    try {
      setMatches(await reel.stock.search(q))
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
    <Modal wide onClose={busy && busy !== 'search' ? undefined : close} testid="stock-dialog">
      <div className="row">
        <h2>Find images on Wikimedia Commons</h2>
        <span className="spacer" />
        <button className="icon-btn" aria-label="Close" onClick={close} disabled={!!busy && busy !== 'search'}><Icon name="x" /></button>
      </div>
      <p className="muted">Search sends only your search words to Wikimedia and loads CC0 image previews. Import saves a copy and its source details in your Library.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void search() }}>
        <input className="input" data-autofocus data-testid="stock-input" type="text" placeholder="Search for a subject" maxLength={100}
          aria-label="Search Wikimedia Commons" value={query} onChange={(e) => setQuery(e.target.value)} disabled={!!busy} />
        <button className="btn primary" type="submit" data-testid="stock-search" disabled={!query.trim() || !!busy}>
          {busy === 'search' ? <Spinner /> : <Icon name="search" size={16} />} Search
        </button>
      </form>
      {error && <p className="banner error" role="alert">{error}</p>}
      {matches && (matches.length ? (
        <div className="stock-results">
          {matches.map((m) => <div key={m.id} className="stock-file" data-testid="stock-result">
            <img alt={m.title} src={m.thumbnail} loading="lazy" />
            <strong className="ellipsis" title={m.title}>{m.title}</strong>
            <span className="ellipsis muted-sm" title={m.author}>{m.license} · {m.author || 'Wikimedia Commons'}</span>
            <div className="row">
              <button className="btn small" title={m.source} onClick={() => reel.stock.openSource(m.id).catch((e) => setError(userMessage(e)))}>
                <Icon name="external" size={13} /> Source
              </button>
              <span className="spacer" />
              <button className="btn small" data-testid="stock-import" onClick={() => add(m.id)} disabled={!!busy}>
                {busy === m.id ? <Spinner /> : <Icon name="download" size={13} />}{place ? 'Import & use' : 'Import'}
              </button>
            </div>
          </div>)}
        </div>
      ) : <p role="status" className="muted">No CC0 images found. Try a different search.</p>)}
    </Modal>
  )
}
