import { useEffect, useState } from 'react'
import type { ProjectJson, Word } from '../../../shared/api'
import { groupWords } from './wordTiming'
import { lookFromStyle, SubtitleSample, type SubtitleLook } from './Player'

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
  return LOOKS.find(({ style }) => style.color === color && style.outlineColor === outline && style.box === !!st.box)?.key ?? ''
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

export function CaptionsPanel({ captions, words, source, change, onPreview }: {
  captions: ProjectJson['captions']; words: Word[]; source?: string
  change: (v: Captions, field?: string) => void; onPreview: (p: { look: SubtitleLook; text: string; at: number } | null) => void
}) {
  const [newFix, setNewFix] = useState({ from: '', to: '' })
  const cap = captions ?? { enabled: true }
  const style = cap.style ?? {}
  const setStyle = (extra: CapStyle, field?: string) => change({ ...cap, style: { ...style, ...extra } }, field)
  const look = lookFromStyle(style)
  const size = Number(style.maxWords ?? 3)
  const local = words.filter((word) => (!word.source || word.source === source) && /[\p{L}\p{N}]/u.test(word.w))
  const opening = groupWords(local.slice(0, size), size, .4)[0]?.words ?? []
  const at = opening.length ? (opening[0].s + opening[0].e) / 2 : .25
  const text = opening.map((word) => word.w.replace(/[.,!?;:]+$/, '')).join(' ') || 'Your words here'
  const sample = style.case === 'lower' ? text.toLocaleLowerCase() :
    style.case === 'title' ? text.replace(/(^|\s)\p{L}/gu, (c) => c.toLocaleUpperCase()) : text
  useEffect(() => {
    onPreview({ look: lookFromStyle(cap.style), at, text: cap.enabled ? sample : '' })
  }, [cap.enabled, cap.style, at, sample, onPreview])

  return (
    <div className="stack caption-panel">
      <label className="toggle">
        <input type="checkbox" checked={cap.enabled} onChange={(e) => change({ ...cap, enabled: e.target.checked })} data-testid="subs-on" />
        Show subtitles in the video
      </label>
      {cap.enabled && <div className="stack" data-testid="caption-controls">
        <h3>Style</h3>
        <Swatches value={lookKey(style)} style={style} text={sample} onPick={(k) => setStyle(LOOKS.find((x) => x.key === k)!.style)} />
        <div className="choice-row">
          <h3>Size</h3>
          <Seg testid="cap-size" value={sizeKey(style)} options={SIZES} onPick={(k) => setStyle({ size: SIZES.find((x) => x.key === k)!.size })} />
        </div>
        <div className="choice-row">
          <h3>Position</h3>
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
        <p className="muted-sm">The preview uses a sample from your first take. Render a new version to see the final spacing and corrections.</p>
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
