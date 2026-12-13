import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Word } from '../../../shared/api'
import { Icon, type IconName } from './icons'
import { groupWords } from './wordTiming'

/** Times in the editor refer to the rendered version. The cut panel shows source timestamps separately. */
export function timecode(seconds: number, detailed = false): string {
  const t = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
  const pad = (part: number) => String(Math.floor(part)).padStart(2, '0')
  return pad(t / 60) + ':' + pad(t % 60) + (detailed ? '.' + pad(Math.floor(t * 100) % 100) : '')
}

export function seek(video: HTMLMediaElement | null, seconds: number) {
  if (video && Number.isFinite(seconds) && Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(seconds, video.duration))
}

/** Follow playback independently of the editor state so updating the playhead never re-renders the entire project. */
export function usePosition(video: HTMLMediaElement | null) {
  const [time, setTime] = useState(0)
  useEffect(() => {
    if (!video) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      setTime(video.currentTime)
      if (!video.paused && !video.ended) frame = requestAnimationFrame(update)
    }
    const events = ['playing', 'pause', 'seeking', 'seeked', 'ended']
    update()
    for (const event of events) video.addEventListener(event, update)
    return () => {
      cancelAnimationFrame(frame)
      for (const event of events) video.removeEventListener(event, update)
    }
  }, [video])
  return time
}

// Keep the last few strips in memory while switching versions. No pixel readback, disk cache or
// active decoders after the samples have been taken. Rendering never interferes with playback.
const samples = new Map<string, HTMLCanvasElement>()
const FRAMES = 16
const CELL = 144
const HEIGHT = 88

const Filmstrip = memo(function Filmstrip({ src, poster }: { src: string; poster?: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    const cached = samples.get(src)
    const strip = cached ?? document.createElement('canvas')
    const sample = strip.getContext('2d')
    if (!sample) return
    if (!cached) {
      strip.width = FRAMES * CELL
      strip.height = HEIGHT
    }
    let count = cached ? FRAMES : 0
    // Repeat each cell at higher zoom levels so the images keep their aspect ratio.
    const draw = () => {
      if (!el.clientWidth || !el.clientHeight) return
      const repeats = Math.max(1, Math.round(el.clientWidth / el.clientHeight / FRAMES / (CELL / HEIGHT)))
      const columns = FRAMES * repeats
      const width = Math.min(CELL, Math.floor(14400 / columns))
      el.width = columns * width
      for (let i = 0; i < count * repeats; i++) {
        ctx.drawImage(strip, Math.floor(i / repeats) * CELL, 0, CELL, HEIGHT, i * width, 0, width, HEIGHT)
      }
      el.dataset.ready = String(count === FRAMES)
    }
    const resize = new ResizeObserver(draw)
    resize.observe(el)
    draw()
    if (cached) return () => resize.disconnect()

    const source = document.createElement('video')
    source.muted = true
    source.preload = 'metadata'
    const release = () => {
      source.onloadedmetadata = null
      source.onseeked = null
      source.onerror = null
      source.removeAttribute('src')
      source.load()
    }
    const next = () => {
      if (count === FRAMES || !Number.isFinite(source.duration) || !source.duration) return release()
      source.currentTime = source.duration * (count + .5) / FRAMES
    }
    source.onloadedmetadata = next
    source.onseeked = () => {
      const w = source.videoWidth
      const h = source.videoHeight
      if (!w || !h) return release()
      const scale = Math.min(w / CELL, h / HEIGHT)
      const y = (h - HEIGHT * scale) * .36
      sample.drawImage(source, (w - CELL * scale) / 2, y, CELL * scale, HEIGHT * scale, count * CELL, 0, CELL, HEIGHT)
      count++
      draw()
      if (count === FRAMES) {
        samples.set(src, strip)
        if (samples.size > 6) samples.delete(samples.keys().next().value!)
      }
      next()
    }
    source.onerror = release
    source.src = src
    return () => { resize.disconnect(); release() }
  }, [src])
  return <canvas className="filmstrip" width={FRAMES * CELL} height={HEIGHT} ref={canvas} aria-hidden
    style={poster ? { backgroundImage: 'url(' + JSON.stringify(poster) + ')' } : undefined} />
})

const SpeechTrack = memo(function SpeechTrack({ words, duration }: { words: Word[]; duration: number }) {
  if (!duration || !words.length) return null
  return (
    <div className="speech-track" aria-hidden>
      {groupWords(words, 12, .4).map(({ start, words: phrase }) => {
        const from = phrase[0].s
        const to = Math.min(duration, phrase.at(-1)!.e)
        return <span key={start} style={{ left: from / duration * 100 + '%', width: Math.max(0, to - from) / duration * 100 + '%' }}>
          <i>{phrase.map((w) => w.w).join(' ')}</i>
        </span>
      })}
    </div>
  )
})

type Loop = { start: number; end: number | null }
function controlInput(target: EventTarget | null) {
  return (target as HTMLElement | null)?.closest?.('input:not(.timeline-seek), textarea, select, [contenteditable], [role="button"], [role="radio"], [role="tab"], .song-preview')
}

export function Timeline({
  video, src, poster, words, fps, locked
}: {
  video: HTMLVideoElement | null; src: string; poster?: string | null; words: Word[]; fps: number; locked: boolean
}) {
  const t = usePosition(video)
  const [duration, setDuration] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [loop, setLoop] = useState<Loop | null>(null)
  const [zoom, setZoom] = useState(1)
  const viewport = useRef<HTMLDivElement>(null)
  const pct = (n: number) => Math.max(0, Math.min(100, duration ? 100 * n / duration : 0))
  const frame = 1 / (fps > 0 ? fps : 30)
  const ready = !!video && !!duration && !locked
  const complete = loop?.end != null
  const play = () => {
    if (!video || !ready) return
    if (!video.paused) return video.pause()
    if (loop?.end && (video.currentTime < loop.start || video.currentTime >= loop.end - .001)) seek(video, loop.start)
    void video.play().catch(() => {})
  }
  const step = (frames: number) => {
    if (!video) return
    video.pause()
    seek(video, video.currentTime + frames * frame)
  }
  const mark = (key: 'i' | 'o' | 'x') => {
    if (!video) return
    const at = video.currentTime
    if (key === 'x') setLoop(null)
    if (key === 'i') setLoop({ start: at, end: (loop?.end ?? 0) > at + frame ? loop!.end : null })
    if (key === 'o' && at >= frame) setLoop({ start: (loop?.start ?? 0) < at - frame ? loop?.start ?? 0 : 0, end: at })
  }
  const mute = () => { if (video) video.muted = !video.muted }

  useEffect(() => {
    if (!video) return
    const read = () => {
      setDuration(Number.isFinite(video.duration) ? video.duration : 0)
      setPlaying(!video.paused)
      setMuted(video.muted)
      setSpeed(video.playbackRate)
    }
    const events = ['loadedmetadata', 'durationchange', 'play', 'pause', 'volumechange', 'ratechange']
    read()
    for (const event of events) video.addEventListener(event, read)
    return () => { for (const event of events) video.removeEventListener(event, read) }
  }, [video])
  useEffect(() => {
    if (!video || !loop?.end) return
    const restart = () => {
      seek(video, loop.start)
      void video.play().catch(() => {})
    }
    video.addEventListener('ended', restart)
    return () => video.removeEventListener('ended', restart)
  }, [loop, video])
  useEffect(() => {
    if (loop?.end && playing && t >= loop.end && video && !video.seeking) seek(video, loop.start)
  }, [video, t, loop, playing])

  useEffect(() => {
    if (!ready || !video) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || controlInput(e.target) || document.querySelector('.modal,.more-menu')) return
      const key = e.key.toLowerCase()
      if (key === 'arrowleft' || key === 'arrowright') step(key === 'arrowleft' ? -1 : 1)
      else if (key === 'j' || key === 'l') seek(video, video.currentTime + (key === 'j' ? -5 : 5))
      else if (key === 'k') play()
      else if (key === 'm') mute()
      else if (key === 'i' || key === 'o' || key === 'x') mark(key)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ready, video, loop, frame])

  useLayoutEffect(() => {
    const el = viewport.current
    if (el && duration && video) el.scrollLeft = el.scrollWidth * video.currentTime / duration - el.clientWidth * .5
  }, [zoom, duration, video])
  useLayoutEffect(() => {
    const el = viewport.current
    if (el && duration && zoom > 1 && playing) {
      const left = el.scrollWidth * t / duration
      if (left > el.scrollLeft + el.clientWidth || left < el.scrollLeft) el.scrollLeft = left - el.clientWidth * .1
    }
  }, [t, playing, duration, zoom])

  const tool = (icon: IconName, label: string, fn: () => void, disabled = !ready) =>
    <button className="icon-btn" title={label} aria-label={label} onClick={fn} disabled={disabled}><Icon name={icon} size={17} /></button>
  const ticks = 8 * zoom
  return (
    <section className="timeline" aria-label="Timeline" data-testid="timeline">
      <div className="transport">
        <div className="transport-side">
          <span className="timecode"><b>{timecode(t, true)}</b> / {timecode(duration, true)}</span>
          {tool(muted ? 'mute' : 'volume', muted ? 'Sound on (M)' : 'Sound off (M)', mute)}
          <select className="speed" aria-label="Playback speed" value={speed} disabled={!ready} onChange={(e) => { if (video) video.playbackRate = Number(e.target.value) }}>
            {[.5, .75, 1, 1.25, 1.5, 2].map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
          </select>
        </div>
        <div className="transport-center">
          {tool('previousFrame', 'Previous frame (←)', () => step(-1))}
          <button className="transport-play" aria-label={playing ? 'Pause' : 'Play'} onClick={play} disabled={!ready} data-testid="timeline-play">
            <Icon name={playing ? 'pause' : 'play'} size={16} stroke={2} />
          </button>
          {tool('nextFrame', 'Next frame (→)', () => step(1))}
        </div>
        <div className="transport-side align-end">
          <span className="loop-label" title="Set loop start (I), then loop end (O)"><Icon name="loop" size={14} /> {complete ? 'Loop on' : 'Loop'}</span>
          <button className="mark-btn" aria-label="Set loop start" title="Set loop start (I)" aria-pressed={!!loop} disabled={!ready} onClick={() => mark('i')}>I</button>
          <button className="mark-btn" aria-label="Set loop end" title="Set loop end (O)" aria-pressed={complete} disabled={!ready || t < frame} onClick={() => mark('o')}>O</button>
          {loop && tool('x', 'Clear loop (X)', () => mark('x'), false)}
          <span className="separator" />
          {tool('minus', 'Zoom out', () => setZoom(zoom / 2), zoom <= 1)}
          <span className="zoom">{zoom}×</span>
          {tool('plus', 'Zoom in', () => setZoom(zoom * 2), zoom >= 8)}
        </div>
      </div>
      <div className="track-viewport" ref={viewport}>
        <div className="track-surface" style={{ width: zoom * 100 + '%' }}>
          <div className="track-ruler" aria-hidden>
            {Array.from({ length: ticks + 1 }, (_, i) => <span key={i}>{timecode(i * duration / ticks, duration < ticks)}</span>)}
          </div>
          <div className="tracks">
            <Filmstrip src={src} poster={poster} />
            <SpeechTrack words={words} duration={duration} />
          </div>
          <div className="track-overlays" aria-hidden>
            {loop && <div className="loop-zone" data-testid="loop-zone" title={timecode(loop.start, true)} style={{ left: pct(loop.start) + '%', right: 100 - pct(loop.end ?? duration) + '%' }} />}
            <span className="track-needle" style={{ left: pct(t) + '%' }} />
          </div>
          <input
            className="timeline-seek" type="range" aria-label="Position in the video" min="0" max={duration || 1}
            disabled={!ready} step={.001} value={duration ? Math.min(t, duration) : 0} aria-valuetext={timecode(t, true)}
            onChange={(e) => seek(video, Number(e.target.value))}
          />
        </div>
      </div>
    </section>
  )
}
