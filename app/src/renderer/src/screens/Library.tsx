import { useCallback, useEffect, useState } from 'react'
import type { LibraryBin, LibraryFile } from '../../../shared/api'
import { niceDate, reel, userMessage } from '../api'
import { FOLDER_APP, Modal, PickFiles, Spinner } from '../components/ui'
import { seekStill } from '../components/Player'
import { Icon, type IconName } from '../components/icons'
import { creditLabel, PhotoCredits } from '../components/PhotoCredits'
import { StockImages } from '../components/StockImages'
import { FindMusic } from '../components/FindMusic'
import { SongPreview } from '../components/SongPreview'
import { EmptySearch, SearchBox } from '../components/Browse'
import { AutomaticVisuals, useVideoImport } from '../App'
import { describeSorted } from './create'

type Bin = LibraryBin['key']
type Preview = { file: LibraryFile; kind: Bin }
const ICON: Record<Bin, IconName> = { raw: 'video', broll: 'film', music: 'music', images: 'image', exports: 'done' }
const HELP: Record<Bin, string> = {
  raw: 'Your original takes appear here.',
  broll: 'Import extra clips to use as cutaways.',
  music: 'Add songs for your soundtrack.',
  images: 'Add pictures, logos and screenshots.',
  exports: 'Your exported reels appear here.'
}
function prettySize(n: number): string {
  if (n > 1e9) return (n / 1e9).toFixed(1) + ' GB'
  if (n > 1e6) return (n / 1e6).toFixed(1) + ' MB'
  return Math.max(1, Math.round(n / 1e3)) + ' KB'
}

function PreviewDialog({ item: { file, kind }, close }: { item: Preview; close: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { startVideo } = useVideoImport()
  const unavailable = () => setError('Preview unavailable. Open the original file to view it.')
  const isVideo = kind !== 'music' && kind !== 'images'
  return (
    <Modal wide onClose={close} testid="asset-preview">
      <div className="row">
        <h2 className="ellipsis">{file.name}</h2>
        <span className="spacer" />
        <button className="icon-btn" aria-label="Close" onClick={close}><Icon name="x" /></button>
      </div>
      <div className="asset-stage">
        {isVideo ? <video src={file.url} controls disablePictureInPicture playsInline onError={unavailable} />
          : kind === 'music' ? <SongPreview file={file} />
          : <img src={file.url} alt={file.name} onError={unavailable} />}
      </div>
      <p className="muted-sm">{prettySize(file.size)} · {niceDate(file.modifiedAt)}</p>
      {file.credit && <PhotoCredits credit={file.credit} />}
      {isVideo && <AutomaticVisuals disabled={busy} />}
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="row">
        <button className="btn" onClick={() => reel.app.openFolder(file.path)}>Show in {FOLDER_APP}</button>
        <span className="spacer" />
        {isVideo && <button className="btn primary" disabled={busy} onClick={async () => {
          setBusy(true)
          await startVideo([file.path], setError)
          setBusy(false)
        }}>{busy ? <Spinner /> : <Icon name="scissors" size={16} />} Start new edit</button>}
      </div>
    </Modal>
  )
}

function BinSection({ bin, open }: { bin: LibraryBin; open: (item: Preview) => void }) {
  const [limit, setLimit] = useState(16)
  const { files, key: kind } = bin
  return (
    <section className="bin" data-testid={'bin-' + kind}>
      <div className="bin-head row">
        <Icon name={ICON[kind]} size={18} /><h2>{bin.label}</h2>
        {!!files.length && <span className="muted-sm">{files.length}</span>}
        <span className="spacer" />
        <button className="btn small ghost" onClick={() => reel.app.openFolder(bin.dir)}>
          <Icon name="folder" size={15} /> Show in {FOLDER_APP}
        </button>
      </div>
      {files.length === 0 ? <p className="empty-bin muted-sm">{HELP[kind]}</p> : (
        <div className={kind === 'music' ? 'files tracks' : 'files'}>
          {files.slice(0, limit).map((file) => (
            <button key={file.path} className="file" onClick={() => open({ file, kind })} title={file.name} data-testid="library-file">
              <span className="file-thumb">
                {kind === 'images' ? <img src={file.url} alt="" loading="lazy" /> :
                  kind === 'music' ? <Icon name="waveform" size={23} /> :
                  <video src={file.url} onLoadedMetadata={(e) => seekStill(e.currentTarget)} preload="metadata" muted disablePictureInPicture />}
              </span>
              <span className="file-name">
                <strong className="ellipsis">{file.name}</strong>
                <span className="muted-sm ellipsis">{file.credit ? creditLabel(file.credit) : prettySize(file.size)}</span>
              </span>
              <span className="file-play"><Icon name={kind === 'images' ? 'eye' : 'play'} size={15} /></span>
            </button>
          ))}
        </div>
      )}
      {files.length > limit && <button className="link" onClick={() => setLimit(limit + 32)}>Show more</button>}
    </section>
  )
}

/** Files dropped anywhere in this view go through the same Library import in App. */
export function Library({ refreshKey = 0 }: { refreshKey?: number }) {
  const [bins, setBins] = useState<LibraryBin[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [stock, setStock] = useState(false)
  const [music, setMusic] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [category, setCategory] = useState('all')
  const [result, setResult] = useState<{ text: string; error?: boolean } | null>(null)
  const load = useCallback(async () => {
    try {
      const all = await reel.library.list()
      setBins(all.map((bin) => bin.key === 'exports'
        ? { ...bin, files: bin.files.filter((f) => /\.(mp4|mov|m4v)$/i.test(f.name)) }
        : bin))
    } catch (e) {
      setResult({ text: userMessage(e), error: true })
    }
  }, [])

  const add = async (paths: string[]) => {
    setBusy(true)
    try {
      const r = await reel.library.add(paths)
      setQuery('')
      setCategory('all')
      setResult({ text: describeSorted(r) || 'Done.' })
      await load()
    } catch (e) {
      setResult({ text: userMessage(e), error: true })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => { void load() }, [load, refreshKey])

  const q = query.trim().toLocaleLowerCase()
  const shown = bins?.filter((bin) => category === 'all' || category === bin.key)
    .map((bin) => ({ ...bin, files: bin.files.filter((f) => !q || f.name.toLocaleLowerCase().includes(q)) }))
    .filter((bin) => !q || bin.files.length)

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Library</h1><p className="muted">Drop files anywhere to sort them by type. Select a file to preview it.</p></div>
        <PickFiles className="btn primary" label="Add files" icon={busy ? <Spinner /> : <Icon name="plus" />} onFiles={add} disabled={busy} />
      </div>
      <div className="row bins-filter">
        <SearchBox value={query} set={setQuery} label="Search files" />
        <select className="filter" aria-label="Media type" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="all">All media</option>
          {bins?.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
        </select>
        <span className="spacer" />
        <button className="btn small" data-testid="music-open" onClick={() => setMusic(true)}><Icon name="music" size={15} /> Find music</button>
        <button className="btn small" data-testid="stock-open" onClick={() => setStock(true)}><Icon name="image" size={15} /> Find images</button>
      </div>
      {result && <div className={`banner ${result.error ? 'error' : 'good'}`} role="status" data-testid="library-result">
        <span>{result.text}</span>
        <button className="icon-btn" aria-label="Dismiss" onClick={() => setResult(null)}><Icon name="x" /></button>
      </div>}
      {!bins && !result && <Spinner />}
      {shown?.length === 0 && <EmptySearch clear={() => setQuery('')} />}
      {shown?.map((bin) => <BinSection key={bin.key} bin={bin} open={setPreview} />)}
      {music && <FindMusic folder={bins?.find((b) => b.key === 'music')?.dir ?? ''} close={() => setMusic(false)} imported={(file) => {
        setQuery('')
        setCategory('music')
        setResult({ text: 'Saved ' + file.name + ' to Music.' })
        void load()
        setMusic(false)
      }} />}
      {stock && <StockImages close={() => setStock(false)} imported={(file) => {
        setQuery('')
        setCategory('images')
        setResult({ text: 'Saved ' + file.name + ' to Images.' })
        void load()
        setStock(false)
      }} />}
      {preview && <PreviewDialog item={preview} close={() => setPreview(null)} />}
    </div>
  )
}
