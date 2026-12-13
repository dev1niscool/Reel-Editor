import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { clock } from '../../../shared/progress'
import { Icon } from './icons'
import { reel } from '../api'
import { CAPTION_EM, ENGINE_WIDTH, fitCaption, spokenAt, type CaptionPreview, type SubtitleLook } from './captionPreview'

/**
 * While our own reel is being dragged out, the window must not treat it as a new video dropped in.
 * Cleared on the next drop or once the mouse moves with no button held.
 */
export function markDraggingOut(): void {
  ;(window as { __rsDraggingOut?: boolean }).__rsDraggingOut = true
  const clear = (e: PointerEvent) => {
    if (e.buttons) return
    ;(window as { __rsDraggingOut?: boolean }).__rsDraggingOut = false
    window.removeEventListener('pointermove', clear)
  }
  window.addEventListener('pointermove', clear)
}
export const draggingOut = (): boolean => !!(window as { __rsDraggingOut?: boolean }).__rsDraggingOut

/** Seek on the element. Local media URLs must stay intact, including their cache key. */
export function seekStill(video: HTMLVideoElement, at = .5) {
  if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(at, video.duration - 1 / 30))
}

const BOX_PAD = 18 // engine captions.BOX_PAD

function captionStyle(look: SubtitleLook, width: number): React.CSSProperties {
  const k = width / ENGINE_WIDTH
  const outline = look.outline > 0 ? Math.max(.6, look.outline * k) : 0
  const style: React.CSSProperties = { top: `${look.position * 100}%`, fontSize: look.size * k, color: look.color }
  if (look.box) {
    const pad = Math.max(look.outline, BOX_PAD) * k
    Object.assign(style, { background: look.outlineColor, padding: `${pad * .35}px ${pad}px` })
  } else {
    // Stroke is centred on the glyph edge, so twice the engine's outline, painted under the fill.
    Object.assign(style, { WebkitTextStroke: `${outline * 2}px ${look.outlineColor}`, paintOrder: 'stroke fill' })
  }
  return style
}

/** The three preset thumbnails stay still while the effect plays in the viewer. */
export function SubtitleSample({ look, text, width }: { look: SubtitleLook; text: string; width: number }) {
  return <div className="sub-sample" style={captionStyle(look, width)} aria-hidden>{text}</div>
}

const FACE = '"Reel Subtitles"'

function CaptionOverlay({ preview, width }: { preview: CaptionPreview; width: number }) {
  const { words, look, text, replay, reduced } = preview
  const [active, setActive] = useState(0)
  const el = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(() => document.fonts.check('600 16px ' + FACE))
  const outline = look.box ? Math.max(look.outline, BOX_PAD) : look.outline

  useEffect(() => {
    if (!ready) void document.fonts.load('600 16px ' + FACE).then(() => setReady(true)).catch(() => {})
  }, [ready])
  const fit = useMemo(() => {
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx) return { size: look.size, split: -1 }
    ctx.font = '600 ' + look.size * CAPTION_EM + 'px ' + FACE
    return fitCaption(text, look.size, outline, (line) => ctx.measureText(line).width)
  }, [text, look.size, outline, ready])

  // Play the whole cue once on request, then return to the word under the playhead.
  const highlight = !!look.highlightColor
  const first = preview.focus
  useLayoutEffect(() => {
    setActive(first)
    if (!replay || reduced || !highlight || words.length < 2) return
    const start = performance.now()
    const last = words.length - 1
    let frame: number
    const tick = (now: number) => {
      const elapsed = (now - start) / 1000
      if (elapsed >= words[last].e) { setActive(first); return }
      setActive(spokenAt(words, Math.max(0, elapsed)))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [replay, reduced, highlight, words, first])

  useLayoutEffect(() => {
    if (!el.current || !look.pop || reduced || !replay) return
    // The exported ASS entrance scales the complete cue from its center, with exponent .6.
    const duration = Math.max(1, Math.min(140, words[words.length - 1].e * 1000))
    const anim = el.current.animate(Array.from({ length: 15 }, (_, i) => ({
      transform: 'translate(-50%, -50%) scale(' + (.94 + .06 * Math.pow(i / 14, .6)) + ')',
      opacity: Math.min(1, duration * i / 14 / 60)
    })), { duration })
    return () => anim.cancel()
  }, [look.pop, reduced, replay, words])

  const style = captionStyle(look, width)
  const k = width / ENGINE_WIDTH
  style.fontSize = fit.size * CAPTION_EM * k
  style.lineHeight = fit.size * k + 'px'
  const current = reduced ? first : active
  return (
    <div ref={el} className="sub-sample cue" style={style} data-testid="sub-preview" data-pop={look.pop} aria-hidden>
      {words.map((word, i) => {
        const on = highlight && current === i
        return (
          <span key={i}>
            {i === fit.split ? <br /> : i > 0 ? ' ' : null}
            <span data-testid={on ? 'caption-active-word' : undefined} style={on ? { color: look.highlightColor! } : undefined}>{word.w}</span>
          </span>
        )
      })}
    </div>
  )
}

function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(300)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [ref])
  return w
}

const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null
  return !!el && !el.classList?.contains('timeline-seek') && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable || el.tagName === 'BUTTON')
}

/**
 * The phone-shaped player: a cover frame until you press play, one big play button and a thin
 * scrub bar instead of the browser's controls (no download, speed or picture-in-picture menu).
 * Space plays and pauses (when you are not typing).
 */
export function PhonePlayer({
  src,
  poster,
  autoPlayMuted,
  subtitle,
  instagram,
  caption,
  original,
  holdingOriginal,
  still,
  stillAt = .5,
  stillMirrored,
  onDuration,
  onVideo,
  safeArea,
  originalAt,
  dragFile,
  className,
  testid = 'player',
  children
}: {
  src: string | null
  poster?: string | null
  /** First arrival after Working: start playing, muted, with a "Tap for sound" chip. */
  autoPlayMuted?: boolean
  /** Live preview of the subtitle style (the drawer). */
  subtitle?: CaptionPreview | null
  /** Faint Instagram buttons + caption area over the video. */
  instagram?: boolean
  caption?: string
  /** The raw footage, shown while "Original" is held down. */
  original?: string | null
  holdingOriginal?: boolean
  /** A still frame (the raw take, no subtitles burned in) under the subtitle preview. */
  still?: string | null
  stillAt?: number
  /** The take is mirrored and the video flips it: show the still flipped too, so it matches. */
  stillMirrored?: boolean
  onDuration?: (seconds: number) => void
  /** A separate, full-width timeline controls the editor preview. */
  onVideo?: (el: HTMLVideoElement | null) => void
  safeArea?: boolean
  originalAt?: (at: number) => number
  /** The file on disk: drag the phone out of the window to put the reel on the desktop or in an upload box. */
  dragFile?: string | null
  className?: string
  /** The video's test id. The Working screen's first look uses its own, so "player" means the Reel screen. */
  testid?: string
  children?: ReactNode
}) {
  const screenRef = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const raw = useRef<HTMLVideoElement>(null)
  const frame = useRef<HTMLVideoElement>(null)
  const width = useWidth(screenRef)
  const inPreview = !!subtitle
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(!!autoPlayMuted)
  const [t, setT] = useState(0)
  const [dur, setDur] = useState(0)
  const [started, setStarted] = useState(false)
  const dragOrigin = useRef<EventTarget | null>(null)

  useLayoutEffect(() => {
    onVideo?.(video.current)
    return () => onVideo?.(null)
  }, [onVideo, src])
  useEffect(() => setUnavailable(null), [still])
  useLayoutEffect(() => {
    if (!inPreview) return
    video.current?.pause()
    if (frame.current) seekStill(frame.current, stillAt)
  }, [inPreview, still, stillAt])

  const toggle = useCallback(() => {
    const v = video.current
    if (!v || inPreview || holdingOriginal) return
    if (v.paused) void v.play().catch(() => {})
    else v.pause()
  }, [inPreview, holdingOriginal])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.code !== 'Space' || typing(e.target) || document.querySelector('.modal-backdrop')) return
      e.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [toggle])

  useEffect(() => {
    if (!autoPlayMuted || !video.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    video.current.muted = true
    void video.current.play().catch(() => {})
  }, [autoPlayMuted, src])

  // For a single take, compare the current word with the same moment in the raw recording.
  const sourceTime = useRef(originalAt)
  sourceTime.current = originalAt
  useEffect(() => {
    const r = raw.current
    if (!r) return
    if (holdingOriginal) {
      video.current?.pause()
      r.currentTime = sourceTime.current?.(video.current?.currentTime ?? 0) ?? 0
      void r.play().catch(() => {})
    } else r.pause()
  }, [holdingOriginal])

  return (
    <div
      className={`phone${className ? ` ${className}` : ''}`}
      draggable={!!dragFile}
      title={dragFile ? 'Drag me out of the window to put your reel on the desktop or in an upload box' : undefined}
      onPointerDown={(e) => {
        dragOrigin.current = e.target
      }}
      onDragStart={(e) => {
        e.preventDefault()
        const origin = dragOrigin.current
        dragOrigin.current = null
        if (!dragFile || !(origin instanceof HTMLElement) || origin.closest('.scrub, button')) return
        markDraggingOut()
        reel.app.startDrag(dragFile)
      }}
      data-testid="phone"
    >
      <div className="phone-screen" ref={screenRef}>
        {src ? (
          <>
            <video
              ref={video}
              key={src}
              src={src}
              poster={!started ? poster ?? undefined : undefined}
              onSeeking={() => setStarted(true)}
              preload="metadata"
              playsInline
              disablePictureInPicture
              controlsList="nodownload noplaybackrate noremoteplayback nofullscreen"
              muted={muted}
              onClick={toggle}
              onPlay={() => {
                setPlaying(true)
                setStarted(true)
              }}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onTimeUpdate={(e) => { if (!onVideo) setT(e.currentTarget.currentTime) }}
              onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
              onLoadedMetadata={(e) => {
                setDur(e.currentTarget.duration || 0)
                onDuration?.(e.currentTarget.duration || 0)
              }}
              data-testid={testid}
            />
            {original && (
              <video
                ref={raw}
                className={`raw-video${holdingOriginal ? ' on' : ''}`}
                src={original}
                preload="metadata"
                playsInline
                muted={muted}
                disablePictureInPicture
                data-testid="original-video"
              />
            )}
            {inPreview && !holdingOriginal && (still && unavailable !== still ? (
              <video className={`raw-video on caption-frame${stillMirrored ? ' mirrored' : ''}`} ref={frame} key={still} src={still} preload="auto"
                onError={() => setUnavailable(still)} onLoadedMetadata={(e) => seekStill(e.currentTarget, stillAt)}
                muted playsInline disablePictureInPicture aria-hidden data-testid="caption-frame" />
            ) : (
              <div className="caption-fallback" data-testid="caption-fallback">
                <Icon name="image" size={22} /> Source frame unavailable
              </div>
            ))}
            {holdingOriginal && <div className="phone-tag">Original</div>}
            {subtitle?.text && !holdingOriginal && <CaptionOverlay preview={subtitle} width={width} />}
            {instagram && !holdingOriginal && <InstagramOverlay caption={caption} />}
            {safeArea && !holdingOriginal && <div aria-hidden className="safe-area" data-testid="safe-area" />}
            {!playing && !holdingOriginal && !inPreview && (!onVideo || !started) && (
              <button className="big-play" onClick={toggle} aria-label="Play" data-testid="play">
                <Icon name="play" size={30} stroke={1.5} />
              </button>
            )}
            {muted && playing && !holdingOriginal && (
              <button
                className="sound-chip"
                onClick={() => {
                  setMuted(false)
                  if (video.current) video.current.muted = false
                }}
                data-testid="tap-for-sound"
              >
                <Icon name="mute" size={16} /> Tap for sound
              </button>
            )}
            {!onVideo && <div className={`scrub${started ? ' shown' : ''}`}>
              <button className="scrub-btn" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
                <Icon name={playing ? 'pause' : 'play'} size={16} stroke={2} />
              </button>
              <input
                type="range"
                min={0}
                max={dur || 1}
                step={0.01}
                value={Math.min(t, dur || 1)}
                aria-label="Position in the video"
                style={{ ['--pct' as string]: `${dur ? (t / dur) * 100 : 0}%` }}
                onChange={(e) => {
                  const v = video.current
                  if (v) v.currentTime = Number(e.target.value)
                  setT(Number(e.target.value))
                }}
              />
              <span className="scrub-time">{clock(dur ? dur - t : 0)}</span>
              <button
                className="scrub-btn"
                onClick={() => {
                  setMuted((m) => !m)
                  if (video.current) video.current.muted = !muted
                }}
                aria-label={muted ? 'Sound on' : 'Sound off'}
              >
                <Icon name={muted ? 'mute' : 'volume'} size={16} stroke={2} />
              </button>
            </div>}
          </>
        ) : (
          children ?? <div className="phone-empty">Your reel will play here.</div>
        )}
      </div>
    </div>
  )
}

/** A faint stand-in for Instagram's buttons and caption, so you can see what they cover. */
export function InstagramOverlay({ caption }: { caption?: string }) {
  return (
    <div className="ig" data-testid="ig-overlay" aria-hidden>
      <div className="ig-side">
        <Icon name="heart" size={22} />
        <Icon name="comment" size={22} />
        <Icon name="send" size={22} />
        <Icon name="bookmark" size={22} />
      </div>
      <div className="ig-bottom">
        <div className="ig-user">
          <span className="ig-avatar" /> yourname
        </div>
        <div className="ig-caption">{caption?.trim() || 'Your post caption shows here'}</div>
      </div>
    </div>
  )
}
