import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { ProjectJson, Word } from '../../../shared/api'
import { captionClock, captionCues, cueAt, defaultHighlight, isYellow, lookFromStyle, type CaptionPreview, type SubtitleLook } from './captionPreview'
import { seek } from './Timeline'
import { SubtitleSample } from './Player'
import { Icon } from './icons'

type CapStyle = Record<string, unknown>
const SIZES = [
  { key: 'small', label: 'Small', size: 84 },
  { key: 'medium', label: 'Medium', size: 105 },
  { key: 'big', label: 'Big', size: 126 }
]
const POSITIONS = [
  { key: 'higher', label: 'Higher', position: 0.66 },
  { key: 'lower', label: 'Lower', position: 0.75 }
]
const LOOKS: { key: string; label: string; style: CapStyle }[] = [
  { key: 'white', label: 'Plain', style: { color: '#FFFFFF', outlineColor: '#000000', box: false } },
  { key: 'yellow', label: 'Yellow', style: { color: '#FFD60A', outlineColor: '#000000', box: false } },
  { key: 'box', label: 'Black box', style: { color: '#FFFFFF', outlineColor: '#000000', box: true } }
]
function sizeKey(st: CapStyle): string {
  return SIZES.find((s) => s.size === Number(st.size ?? 105))?.key ?? ''
}
function positionKey(st: CapStyle): string {
  return POSITIONS.find((p) => p.position === Number(st.position ?? .75))?.key ?? ''
}
function lookKey(st: CapStyle): string {
  const color = String(st.color ?? '#FFFFFF').toUpperCase()
  const outline = String(st.outlineColor ?? '#000000').toUpperCase()
  return LOOKS.find(({ key, style }) => (style.color === color || key === 'yellow' && isYellow(color))
    && style.outlineColor === outline && style.box === !!st.box)?.key ?? ''
}

function pickWithArrows(event: React.KeyboardEvent<HTMLDivElement>) {
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
  const index = buttons.indexOf(event.target as HTMLButtonElement)
  const direction = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : 0
  if (!direction || index < 0) return
  event.preventDefault()
  const button = buttons[(index + direction + buttons.length) % buttons.length]
  button.click()
  button.focus()
}

function Seg({ value, options, onPick, testid }: { value: string; options: { key: string; label: string }[]; onPick: (k: string) => void; testid: string }) {
  return (
    <div className="seg" onKeyDown={pickWithArrows} role="radiogroup" aria-label={testid === 'cap-size' ? 'Caption size' : 'Caption position'} data-testid={testid}>
      {options.map((o) => (
        <button key={o.key} role="radio" aria-checked={o.key === value} tabIndex={o.key === (value || options[0].key) ? 0 : -1} className={o.key === value ? 'on' : ''} onClick={() => onPick(o.key)} data-testid={`${testid}-${o.key}`}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Compare presets against the same image and words. */
function Swatches({ value, style, text, onPick }: { value: string; style: CapStyle; text: string; onPick: (k: string) => void }) {
  return (
    <div className="swatches" onKeyDown={pickWithArrows} role="radiogroup" aria-label="Subtitle style" data-testid="cap-look">
      {LOOKS.map((o) => {
        const look: SubtitleLook = { ...lookFromStyle({ ...style, ...o.style }), position: 0.5 }
        return (
          <button
            key={o.key}
            role="radio"
            aria-checked={o.key === value}
            tabIndex={o.key === (value || LOOKS[0].key) ? 0 : -1}
            className={`swatch${o.key === value ? ' on' : ''}`}
            onClick={() => onPick(o.key)}
            data-testid={`cap-look-${o.key}`}
          >
            <span className="swatch-label">{o.label}</span>
            <span className="swatch-frame">
              <SubtitleSample look={{ ...look, size: Math.min(look.size, 105) }} text={text} width={92} />
            </span>
          </button>
        )
      })}
    </div>
  )
}


type Captions = NonNullable<ProjectJson['captions']>

export function CaptionsPanel({ captions, words, output, order, sources, video, change, onPreview }: {
  captions: ProjectJson['captions']; words: Word[]; output?: Word[]; order?: string[]
  sources: ProjectJson['sources']; video: HTMLVideoElement | null
  change: (v: Captions, field?: string) => void; onPreview: (p: CaptionPreview | null) => void
}) {
  const [newFix, setNewFix] = useState({ from: '', to: '' })
  const cap = captions ?? { enabled: true }
  const style = cap.style ?? {}
  const setStyle = (extra: CapStyle, field?: string) => change({ ...cap, style: { ...style, ...extra } }, field)
  const look = useMemo(() => lookFromStyle(cap.style), [cap.style])
  const size = Number(style.maxWords ?? 3)
  const digits = !('digits' in cap) || cap.digits !== false
  // Freeze the opening position, then navigate cues separately from undoable style changes.
  const [playhead] = useState(() => video?.currentTime ?? 0)
  const clock = useMemo(() => captionClock(words, output, order, playhead), [words, output, order, playhead])
  const cues = useMemo(() => captionCues(clock.words, size, style.case, cap.corrections, digits),
    [clock.words, size, style.case, cap.corrections, digits])
  const [selection, select] = useState<{ clock: typeof clock; cursor: number } | null>(null)
  const cursor = selection?.clock === clock ? selection.cursor : clock.playhead
  const sample = useMemo(() => cueAt(clock, cues, cursor), [clock, cues, cursor])
  const source = sources?.find((take) => take.id === (sample.source || sources[0]?.id))
  const move = (index: number, word = 0) => {
    const cue = cues[index]
    if (!cue) return
    const at = cue.s + cue.words[word].s
    select({ clock, cursor: at })
    if (clock.timed) seek(video, at)
  }
  const [previewRun, setRun] = useState({ sample, count: 0 })
  const replay = previewRun.sample === sample ? previewRun.count : 0
  const [customHighlight, setCustomHighlight] = useState<string | null>(null)
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const highlight = look.highlightColor ?? customHighlight ?? defaultHighlight(look.color)
  const collision = !!look.highlightColor && (look.color.toUpperCase() === highlight || isYellow(look.color) && isYellow(highlight))
  const canReplay = reduced ? !!look.highlightColor && sample.words.length > 1 : !!look.highlightColor || look.pop
  const play = () => {
    if (reduced) move(sample.index, (sample.focus + 1) % sample.words.length)
    else setRun({ sample, count: replay + 1 })
  }
  const updateHighlight = (color: string) => {
    setCustomHighlight(color)
    setStyle({ highlightColor: color.toUpperCase() }, 'caption-highlight')
  }
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => { setRun((run) => ({ ...run, count: 0 })); setReduced(media.matches) }
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useLayoutEffect(() => {
    onPreview({ ...sample, look, replay, reduced, mirrored: source?.mirror === true, text: cap.enabled ? sample.text : '' })
  }, [cap.enabled, look, sample, replay, reduced, source?.mirror, onPreview])

  return (
    <div className="stack caption-panel">
      <div className="row wrap">
        <label className="toggle">
          <input type="checkbox" checked={cap.enabled} onChange={(e) => change({ ...cap, enabled: e.target.checked })} data-testid="subs-on" />
          Show subtitles in the video
        </label>
        <span className="spacer" />
        {cap.enabled && clock.words.length > 0 && (
          <div className="cue-nav" role="group" aria-label="Preview caption">
            <button className="icon-btn" title="Previous caption" aria-label="Previous caption" data-testid="cap-prev"
              disabled={sample.index === 0} onClick={() => move(sample.index - 1)}><Icon name="next" size={15} /></button>
            <span data-testid="cap-cue" aria-live="polite">{sample.index + 1} of {cues.length}</span>
            <button className="icon-btn" title="Next caption" aria-label="Next caption" data-testid="cap-next"
              disabled={sample.index === cues.length - 1} onClick={() => move(sample.index + 1)}><Icon name="next" size={15} /></button>
          </div>
        )}
      </div>
      {cap.enabled && <div className="stack" data-testid="caption-controls">
        <Swatches value={lookKey(style)} style={style} text={sample.text} onPick={(k) => setStyle(LOOKS.find((x) => x.key === k)!.style)} />
        <div className="caption-effects" role="group" aria-label="Caption effects">
          <div className="row">
            <label className="toggle">
              <input type="checkbox" checked={!!look.highlightColor} data-testid="cap-highlight" onChange={(e) => {
                setStyle({ highlightColor: e.target.checked ? highlight.toUpperCase() : null })
                if (e.target.checked && !reduced) play()
              }} />
              Highlight spoken word
            </label>
            <label className="caption-color highlight-color" title="Highlight color">
              <span>{highlight.toUpperCase()}</span>
              <input type="color" aria-label="Highlight color" data-testid="cap-highlight-color"
                value={highlight} disabled={!look.highlightColor} onChange={(e) => updateHighlight(e.target.value)} />
            </label>
          </div>
          {collision && (
            <p className="muted-sm" role="status">These colors look alike.{' '}
              <button className="link" onClick={() => updateHighlight(defaultHighlight(look.color))}>
                Try {isYellow(look.color) ? 'mint' : 'yellow'}
              </button>
            </p>
          )}
          <div className="row">
            <label className="toggle">
              <input type="checkbox" checked={look.pop} data-testid="cap-pop" onChange={(e) => {
                setStyle({ pop: e.target.checked })
                if (e.target.checked && !reduced) play()
              }} />
              Pop in
            </label>
            <button className="tool" data-testid="cap-replay" onClick={play} disabled={!canReplay}
              title={reduced ? 'Reduced motion is on. Step through highlighted words.' : 'Play the sample once'}>
              <Icon name="play" size={13} /> {reduced ? 'Next word' : 'Replay effects'}
            </button>
          </div>
        </div>
        <div className="choice-row">
          <h3>Size{!sizeKey(style) && <span className="custom-value">{look.size}</span>}</h3>
          <Seg testid="cap-size" value={sizeKey(style)} options={SIZES} onPick={(k) => setStyle({ size: SIZES.find((x) => x.key === k)!.size })} />
        </div>
        <div className="choice-row">
          <h3>Position{!positionKey(style) && <span className="custom-value">{Math.round(look.position * 100)}%</span>}</h3>
          <Seg testid="cap-pos" value={positionKey(style)} options={POSITIONS} onPick={(k) => setStyle({ position: POSITIONS.find((x) => x.key === k)!.position })} />
        </div>
        <div className="choice-row">
          <h3>Letter case</h3>
          <select aria-label="Letter case" className="filter" value={String(style.case ?? 'upper')} onChange={(e) => setStyle({ case: e.target.value })}>
            <option value="upper">ALL CAPS</option>
            <option value="as-is">As spoken</option>
            <option value="title">Title Case</option>
            <option value="lower">lowercase</option>
          </select>
        </div>
        <div className="choice-row">
          <h3>Words per line</h3>
          <div className="row">
            <input className="slider" aria-label="Maximum words per line" type="range" min="1" max="12" step="1" value={size}
              onChange={(e) => setStyle({ maxWords: Number(e.target.value) }, 'caption-words')} />
            <output>{size}</output>
          </div>
        </div>
        <details className="components fine-tune">
          <summary>Custom colors and spacing</summary>
          <div className="stack">
            <div className="row">
              <label className="caption-color">
                <input type="color" value={look.color} data-testid="caption-color" onChange={(e) => setStyle({ color: e.target.value }, 'caption-color')} />
                Text
              </label>
              <label className="caption-color">
                <input type="color" value={look.outlineColor} onChange={(e) => setStyle({ outlineColor: e.target.value }, 'caption-outlineColor')} />
                {look.box ? 'Background' : 'Outline'}
              </label>
              <span className="spacer" />
              <label className="toggle"><input type="checkbox" checked={look.box} onChange={(e) => setStyle({ box: e.target.checked })} /> Solid box</label>
            </div>
            {[
              { key: 'size', label: 'Text size', value: look.size, min: 10, max: 300, unit: '' },
              { key: 'position', label: 'Position', value: Math.round(look.position * 100), min: 5, max: 95, unit: '%' },
              { key: 'outline', label: look.box ? 'Padding' : 'Outline width', value: look.box ? Math.max(18, look.outline) : look.outline, min: look.box ? 18 : 0, max: 40, unit: '' }
            ].map(({ key, label, value, min, max, unit }) => (
              <label className="choice-row" key={key}>
                <span>{label}</span>
                <span className="row">
                  <input type="range" className="slider" min={min} max={max} step="1" value={value} aria-label={label}
                    onChange={(e) => setStyle({ [key]: Number(e.target.value) / (key === 'position' ? 100 : 1) }, 'caption-' + key)} />
                  <output>{value}{unit}</output>
                </span>
              </label>
            ))}
          </div>
        </details>
        <p className="muted-sm">{clock.timed
          ? 'Preview captions on your original footage. The final render includes your zooms and visuals.'
          : 'Preview timing is approximate until you render this cut.'}</p>
      </div>}
      <h3 style={{ marginTop: 10 }}>Fix a word</h3>
      <p className="muted-sm">Replace misspellings in the captions. The source transcript stays the same.</p>
      <div className="list">
        {(captions?.corrections ?? []).map((c, i) => (
          <div key={i} className="list-item">
            <span>"{c.from}" becomes "{c.to}"</span>
            <span className="spacer" />
            <button
              className="btn small ghost"
              onClick={() =>
                change({
                  ...(captions ?? { enabled: true }),
                  corrections: (captions?.corrections ?? []).filter((_, j) => j !== i)
                })
              }
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      <div className="row">
        <input className="input" aria-label="Wrong word" placeholder="Wrong word" value={newFix.from} onChange={(e) => setNewFix({ ...newFix, from: e.target.value })} />
        <input className="input" aria-label="Right word" placeholder="Right word" value={newFix.to} onChange={(e) => setNewFix({ ...newFix, to: e.target.value })} />
        <button
          className="btn"
          disabled={!newFix.from.trim() || !newFix.to.trim()}
          onClick={() => {
            change({
              ...(captions ?? { enabled: true }),
              corrections: [...(captions?.corrections ?? []), { from: newFix.from.trim(), to: newFix.to.trim() }]
            })
            setNewFix({ from: '', to: '' })
          }}
        >
          Add
        </button>
      </div>
    </div>
  )
}
