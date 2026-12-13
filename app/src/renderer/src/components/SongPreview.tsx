import { useEffect, useMemo, useState } from 'react'
import type { LibraryFile, SongInfo } from '../../../shared/api'
import { reel } from '../api'
import { Icon } from './icons'
import { Spinner } from './ui'
import { seek, timecode, usePosition } from './Timeline'

// Share a bounded, local-only analysis between the Library preview and a new track selection.
const analyses = new Map<string, Promise<SongInfo>>()
export function analyzeSong(file: LibraryFile) {
  const key = JSON.stringify([file.path, file.size, file.modifiedAt])
  const cached = analyses.get(key)
  if (cached) return cached
  const task = reel.music.analyze(file.path).catch((e) => {
    analyses.delete(key)
    throw e
  })
  analyses.set(key, task)
  if (analyses.size > 32) analyses.delete(analyses.keys().next().value!)
  return task
}

const reason = {
  beat: 'First clear beat',
  music: 'Music after the intro',
  silence: 'After leading silence',
  beginning: 'Beginning of track'
}

/** Left to right is the entire song. Scrubbing moves the listening cursor, never the edit. */
export function SongPreview({ file, start = 0, setStart }: {
  file: LibraryFile; start?: number; setStart?: (time: number) => void
}) {
  const [player, setPlayer] = useState<HTMLAudioElement | null>(null)
  const [info, setInfo] = useState<SongInfo | null>(null)
  const [duration, setDuration] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState(false)
  const [failed, setFailed] = useState(false)
  const cursor = usePosition(player)
  const total = duration || info?.duration || 0
  const suggested = info?.startAt ?? 0
  const atSuggestion = Math.abs(start - suggested) < .001
  const percent = (t: number) => (total ? Math.min(100, Math.max(0, t * 100 / total)) : 0) + '%'
  const bars = useMemo(() => {
    const data = info?.waveform ?? []
    return data.map((value, i) => {
      const height = Math.max(1, Math.min(value, 1) * 27)
      return 'M' + ((i + .5) * 480 / data.length) + ' ' + (30 - height) + 'v' + 2 * height
    }).join('')
  }, [info])

  useEffect(() => {
    let live = true
    void analyzeSong(file).then((s) => { if (live) setInfo(s) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [file])
  useEffect(() => {
    const stopOther = (e: Event) => {
      if (e.target === player) document.querySelector<HTMLVideoElement>('.phone-screen video')?.pause()
      else if (e.target instanceof HTMLMediaElement) player?.pause()
    }
    document.addEventListener('play', stopOther, true)
    return () => document.removeEventListener('play', stopOther, true)
  }, [player])

  useEffect(() => {
    if (player && duration && player.paused) seek(player, start)
  }, [player, duration, start])

  const preview = () => {
    if (!player) return
    if (!player.paused) return player.pause()
    if (player.ended || total - cursor < .05) seek(player, start)
    void player.play().catch(() => setError(true))
  }
  const place = (seconds: number) => {
    const t = Math.max(0, Math.min(total - .05, seconds))
    seek(player, t)
    setStart?.(Number(t.toFixed(3)))
  }
  return (
    <div className="song-preview" data-testid="song-preview">
      <audio ref={setPlayer} preload="metadata" src={file.url} onError={() => setError(true)}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)} />
      <div className="row">
        <button className="song-play" data-testid="song-play" onClick={preview} disabled={error || !duration}
          aria-label={playing ? 'Pause track' : 'Play track'}><Icon name={playing ? 'pause' : 'play'} size={15} /></button>
        <div className="spacer">
          <strong className="ellipsis">{file.name.replace(/\.[^.]+$/, '')}</strong>
          <div className="song-stats">
            {timecode(cursor, true)} / {timecode(total)}
            {info?.bpm && <span>{Math.round(info.bpm)} BPM</span>}
          </div>
        </div>
        {setStart && <button className="btn small" data-testid="song-start" disabled={error || !total || cursor >= total}
          onClick={() => place(cursor)}>Use cursor</button>}
      </div>
      <div className="song-wave">
        {bars ? (
          <svg aria-hidden viewBox="0 0 480 60" preserveAspectRatio="none" data-testid="song-waveform">
            <path d={bars} stroke="#696970" />
            <path d={bars} stroke="currentColor" style={{ clipPath: 'inset(0 0 0 ' + percent(start) + ')' }} />
          </svg>
        ) : (
          <span className="muted-sm">
            {failed ? 'Waveform unavailable' : <><Spinner /> Analyzing locally…</>}
          </span>
        )}
        {setStart && <i className="song-mark" style={{ left: percent(start) }} />}
        <i className="song-cursor" style={{ left: percent(cursor) }} />
        <input type="range" aria-label="Seek in song" aria-valuetext={timecode(cursor, true)} min={0} step={.01}
          value={Math.min(cursor, total)} max={total || 1} disabled={!duration || error}
          onChange={(e) => seek(player, Number(e.target.value))} />
      </div>
      {error && <p role="alert" className="muted-sm">This audio format can’t be previewed here.</p>}
      {setStart && <div className="row song-actions">
        <button className="start-mark" title="Listen from the selected start" onClick={() => seek(player, start)}>
          Start {timecode(start, true)}
        </button>
        <span className="spacer" />
        {info && suggested > 0 && (atSuggestion
          ? <span className="muted-sm" data-testid="song-suggested">{reason[info.reason]}</span>
          : <button className="btn small" data-testid="song-suggest" title={reason[info.reason]} onClick={() => place(suggested)}>
            Suggested {timecode(suggested, true)}
          </button>)}
        <button className="btn small ghost" data-testid="song-reset" onClick={() => place(0)}>From start</button>
      </div>}
    </div>
  )
}
