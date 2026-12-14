import { useEffect, useMemo, useState } from 'react'
import type { LibraryBin, LibraryFile, ProjectDetail, ProjectJson, Word } from '../../../shared/api'
import { visualAssets, visualPicks, type VisualAsset, type VisualPick } from '../../../shared/visual-picks'
import { reel, userMessage } from '../api'
import { useNotify } from '../App'
import { seekStill } from './Player'
import { Icon } from './icons'
import { PhotoCredits } from './PhotoCredits'
import { StockImages } from './StockImages'
import { FindMusic } from './FindMusic'
import { SongPreview } from './SongPreview'
import { timecode } from './Timeline'
import '../styles/visual-picks.css'

type Music = NonNullable<ProjectJson['music']>
type Visuals = NonNullable<ProjectJson['broll']>
const TREATMENTS: Record<string, string> = {
  'card-above-head': 'Picture above your head',
  'full-frame': 'Full screen',
  'phone-card': 'Phone frame',
  'side-card': 'To the side',
  'split-top': 'Top half'
}
const LEVELS = [
  { key: 'under-voice', label: 'Under my voice' },
  { key: 'quiet', label: 'Quiet' },
  { key: 'loud-intro', label: 'Loud intro, then under my voice' }
]

/** The project schema uses Library-relative paths, never the absolute source chosen in a picker. */
function useMedia() {
  const [bins, setBins] = useState<LibraryBin[]>([])
  const notify = useNotify()
  const load = () => reel.library.list().then((next) => { setBins(next); return next }).catch((e) => {
    notify(userMessage(e), 'error')
    return []
  })
  useEffect(() => { void load() }, [])
  const choose = async (type: 'music' | 'images') => {
    try {
      const files = await reel.library.choose(type)
      const refreshed = await load()
      const dest = files.find((f) => f.bin === type && f.dest)?.dest
      if (!dest && files.length) notify(files[0].reason || 'Could not import this file.', 'error')
      const name = dest?.split(/[\\/]/).pop()
      return refreshed.find((bin) => bin.key === type)?.files.find((f) => f.path === dest || f.name === name)
    } catch (e) {
      notify(userMessage(e), 'error')
    }
  }
  return { load, choose, bins, files: (type: LibraryBin['key']) => bins.find((b) => b.key === type)?.files ?? [] }
}

export function MusicPanel({ music, change, select }: {
  music?: Music; change: (m: Music) => void; select: (m: Music, file: LibraryFile) => void
}) {
  const { files, choose, load, bins } = useMedia()
  const tracks = files('music')
  const [finding, setFinding] = useState(false)
  const enabled = !!music?.track && music.enabled
  const active = enabled ? tracks.find((m) => music.track === 'Library/Music/' + m.name) : undefined
  const pick = (file: LibraryFile) => select({
    ...music, track: 'Library/Music/' + file.name, enabled: true, startAt: 0, level: music?.level ?? 'under-voice'
  }, file)

  return (
    <div className="stack music-panel">
      <div className="row">
        <h3>Soundtrack</h3>
        <span className="spacer" />
        <button className="btn small" data-testid="music-add" onClick={async () => {
          const track = await choose('music')
          if (track) pick(track)
        }}><Icon name="plus" size={15} /> Import a song</button>
        <button className="btn small" data-testid="music-open" onClick={() => setFinding(true)}><Icon name="search" size={15} /> Find music</button>
      </div>
      <div className="list track-list" role="radiogroup" aria-label="Soundtrack">
        <label className={!enabled ? 'radio on' : 'radio'}>
          <input type="radio" name="track" checked={!enabled} onChange={() => change({ ...music, enabled: false, track: null })} />
          No music
        </label>
        {tracks.map((m) => {
          const on = enabled && active?.path === m.path
          return (
            <label key={m.path} title={m.name} className={on ? 'radio on' : 'radio'}>
              <input type="radio" name="track" checked={on} onChange={() => pick(m)} />
              <span className="ellipsis">{m.name.replace(/\.[^.]+$/, '')}</span>
              <span className="spacer" /><Icon name="waveform" size={16} />
            </label>
          )
        })}
      </div>
      {enabled && (
        <>
          {active && <SongPreview key={active.url} file={active} start={music.startAt}
            setStart={(startAt) => change({ ...music, startAt })} />}
          {!active && bins.length > 0 && <p className="muted-sm" role="alert">The selected track is missing from your Library.</p>}
          <label className="choice-row">
            <span>Volume</span>
            <select className="filter" aria-label="How loud" value={music.level ?? 'under-voice'} onChange={(e) => change({ ...music, level: e.target.value })}>
              {LEVELS.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
            </select>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={music.loop ?? false} onChange={(e) => change({ ...music, loop: e.target.checked })} data-testid="music-loop" />
            Loop music to the end of the reel
          </label>
          <p className="muted-sm">New tracks start at the first clear beat or after an intro when detected. Scrub to listen, then choose Use cursor to change the start. The rendered version mixes in your voice and fades out.</p>
        </>
      )}
      {finding && <FindMusic folder={bins.find((b) => b.key === 'music')?.dir ?? ''} close={() => setFinding(false)}
        imported={(file) => { setFinding(false); void load(); pick(file) }} />}
    </div>
  )
}

function AssetPreview({ asset }: { asset: VisualAsset }) {
  return asset.video
    ? <video src={asset.file.url} onLoadedMetadata={(e) => seekStill(e.currentTarget)} preload="metadata" muted />
    : <img src={asset.file.url} alt="" />
}

type VisualProps = {
  d: ProjectDetail; list: Visuals; words: Word[]; hidden: string[]; change: (v: Visuals) => void
}

function WordMatches({ d, assets, list, words, change }: Omit<VisualProps, 'hidden'> & { assets: VisualAsset[] }) {
  const [treatment, setTreatment] = useState('full-frame')
  const [limit, setLimit] = useState(3)
  // Keep the chosen row in place so a second click cannot add the next file by accident.
  // The drawer's draft still owns the actual selection, including undo and redo.
  const [added, setAdded] = useState<Visuals>([])
  const staged = new Set(added.filter(item => list.includes(item)).map(item => item.asset))
  const { picks, estimated } = useMemo(() => visualPicks(d.words, words, d.project.cut,
    d.versions.find(v => v.n === d.version)?.words, assets, list.filter(item => !added.includes(item))),
  [d, words, assets, list, added])
  const add = ({ asset, anchor }: VisualPick) => {
    const item = { id: 'b' + Date.now().toString(36), anchor, treatment, asset: asset.path, params: { hold: 2 } }
    setAdded(previous => [...previous, item])
    change([...list, item])
  }
  return (
    <section className="visual-matches" data-testid="visual-matches" aria-label="Matches from your Library">
      {!picks.length ? <div role="status">
        <h3>{!words.length ? 'No spoken words in this cut' : !assets.length ? 'No pictures or clips in your Library'
          : list.length ? 'No more matches with room in this edit' : 'No matching filenames'}</h3>
        <p className="muted-sm">{!words.length ? 'Keep some words in Cut to place a visual.'
          : 'Try a filename that includes a word you say, like “coast.jpg”. Add a picture, find an image or import a clip in Library.'}</p>
      </div> : <>
        <div className="row">
          <h3 className="spacer">Filename matches</h3>
          <select className="filter" aria-label="Placement for new matches" value={treatment} onChange={e => setTreatment(e.target.value)}>
            {Object.entries(TREATMENTS).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
        </div>
        <p className="muted-sm">From your Library · {estimated ? 'Estimated times' : 'Time spoken'} · About 2 seconds each</p>
        {picks.slice(0, limit).map(pick => {
          const { asset, seconds, phrase } = pick
          const selected = staged.has(asset.path)
          return (
            <div className="visual-match" key={asset.path} data-testid="visual-match">
              <AssetPreview asset={asset} />
              <div>
                <div className="row">
                  <span className="match-time">{estimated && '≈'}{timecode(seconds + 1e-6, !estimated)}</span>
                  <strong className="ellipsis" title={phrase}>“{phrase}”</strong>
                </div>
                <p className="muted-sm ellipsis" title={asset.file.name}>{asset.file.name}</p>
              </div>
              <button className="btn small" disabled={selected} onClick={() => add(pick)}
                aria-label={`${selected ? 'Added' : 'Add'} ${asset.file.name} at “${phrase}”`}>
                <Icon name={selected ? 'check' : 'plus'} size={14} /> {selected ? 'Added' : 'Add'}
              </button>
            </div>
          )
        })}
        {picks.length > limit && <button className="btn small ghost" onClick={() => setLimit(limit + 3)}>
          More matches <Icon name="down" size={14} />
        </button>}
      </>}
    </section>
  )
}

export function VisualsPanel({ d, list, words, hidden, change }: VisualProps) {
  const { load, bins, choose } = useMedia()
  const [matching, setMatching] = useState(false)
  const [stock, setStock] = useState(false)
  const [picking, setPicking] = useState<string | null>(null)
  const [treatment, setTreatment] = useState('card-above-head')
  const [seconds, setSeconds] = useState(2)
  const [offset, setOffset] = useState(0)
  const assets = useMemo(() => visualAssets(bins), [bins])
  const pickedCredit = picking ? assets.find((a) => a.path === picking)?.file.credit : undefined
  const anchor = (item: Visuals[number]) => {
    const i = d.words.findIndex((w) => w.id === item.anchor.from)
    const j = d.words.findIndex((w) => w.id === item.anchor.to)
    return i < 0 ? '' : d.words.slice(i, Math.min(j + 1, i + 8)).map((w) => w.w).join(' ')
  }
  const place = (i: number) => {
    if (!picking) return
    let j = i
    while (j + 1 < words.length && words[j + 1].source === words[i].source && words[j + 1].e - words[i].s <= seconds) j++
    change([...list, {
      id: 'b' + Date.now().toString(36), anchor: { from: words[i].id, to: words[j].id }, treatment, asset: picking
    }])
    setPicking(null)
  }

  return (
    <div className="stack visuals">
      {picking ? (
        <div className="stack" data-testid="pick-word">
          <h3>Place a visual</h3>
          <span className="ellipsis muted-sm">{picking.split('/').pop()}</span>
          {pickedCredit && <PhotoCredits credit={pickedCredit} />}
          <label className="choice-row">
            <span>Placement</span>
            <select className="filter" value={treatment} onChange={(e) => setTreatment(e.target.value)}>
              {Object.entries(TREATMENTS).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          <label className="choice-row">
            <span>Duration</span>
            <div className="row">
              <input className="slider" type="range" min="1" max="8" step=".5" value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} />
              <output>~{seconds}s</output>
            </div>
          </label>
          <p className="muted">Click the first word to place it. The end snaps to a word in this take.</p>
          <div className="pick-words">
            {words.map((w, i) => <button key={w.id} className="word" onClick={() => place(i)}>{w.w}</button>)}
          </div>
          <div><button className="btn ghost small" onClick={() => setPicking(null)}>Cancel</button></div>
        </div>
      ) : (
        <>
          <div className="row wrap">
            <button className="btn small" data-testid="picture-add" onClick={async () => {
              const file = await choose('images')
              if (file) setPicking('Library/Images/' + file.name)
            }}><Icon name="plus" size={15} /> Add a picture</button>
            <button className="btn small" data-testid="stock-open" onClick={() => setStock(true)}>
              <Icon name="search" size={15} /> Find images
            </button>
            <button className="btn small match-toggle" data-testid="visual-match-toggle" onClick={() => setMatching(!matching)}
              title={matching ? 'Choose a picture or clip manually' : 'Match local filenames to words in this edit'}>
              <Icon name={matching ? 'grid' : 'transcript'} size={15} /> {matching ? 'Show library' : 'Match words'}
            </button>
          </div>
          {matching ? <WordMatches d={d} assets={assets} list={list} words={words} change={change} /> : assets.length > 0 && <div className="stack">
            <p className="muted">Choose a picture or clip, then select its first word.</p>
            <div className="visual-assets" data-testid="library-pictures">
              {assets.slice(offset, offset + 8).map(asset => (
                <button key={asset.file.path} title={asset.file.name} onClick={() => setPicking(asset.path)}>
                  <AssetPreview asset={asset} />
                  <span className="ellipsis">{asset.file.name}</span>
                </button>
              ))}
            </div>
            {assets.length > 8 && <div className="row">
              <button className="btn small" disabled={offset <= 0} onClick={() => setOffset(offset - 8)}>Previous</button>
              <button className="btn small" disabled={offset + 8 >= assets.length} onClick={() => setOffset(offset + 8)}>Next</button>
            </div>}
          </div>}
        </>
      )}
      {(!matching || list.length > 0) && <h3>In this edit</h3>}
      {!list.length && !matching && <p className="muted-sm">No visuals yet. Import cutaway clips from the Library.</p>}
      {list.map((b) => {
        const local = assets.find((a) => a.path === b.asset)
        const thumb = d.brollThumbs?.[b.id] ?? (local?.video ? null : local?.file.url)
        return (
          <div key={b.id} className="list-item visual-item">
            {thumb
              ? <img className="broll-thumb" src={thumb} alt="" data-testid="broll-thumb" />
              : <span className="broll-thumb"><Icon name={b.asset ? 'film' : 'type'} /></span>}
            <div className="spacer">
              <strong>“{anchor(b)}”</strong>
              <p className="muted-sm">{TREATMENTS[b.treatment] ?? b.treatment.replaceAll('-', ' ')}</p>
              {hidden.includes(b.id) && <p className="muted-sm">Hidden by cut</p>}
            </div>
            <button className="btn small ghost danger" onClick={() => change(list.filter((x) => x.id !== b.id))}>Remove</button>
            {local?.file.credit && <PhotoCredits credit={local.file.credit} />}
          </div>
        )
      })}
      {stock && <StockImages place close={() => setStock(false)} imported={(file) => {
        void load()
        setStock(false)
        setPicking('Library/Images/' + file.name)
      }} />}
    </div>
  )
}
