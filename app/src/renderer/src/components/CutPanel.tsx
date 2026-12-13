import { useMemo, useRef, useState } from 'react'
import type { ProjectJson, Word } from '../../../shared/api'
import { isMirrored, withMirror } from '../../../shared/mirror'
import { SearchBox } from './Browse'
import { timecode } from './Timeline'
import { Icon } from './icons'

/** Group one speaker's uninterrupted take. Never span files. */
function takes(words: Word[]) {
  const out: { words: Word[]; start: number }[] = []
  words.forEach((w, i) => {
    const prev = words[i - 1]
    if (!prev || prev.source !== w.source || w.s - prev.e > 1) out.push({ words: [], start: i })
    out.at(-1)!.words.push(w)
  })
  return out
}

export function CutPanel({
  words, kept, project, update, keep, warning
}: {
  words: Word[]; kept: Set<string>; project: ProjectJson
  update: <K extends keyof ProjectJson>(k: K, v: ProjectJson[K]) => void
  keep: (ids: Set<string>) => void
  warning: string
}) {
  const [query, setQuery] = useState('')
  const anchor = useRef<number | null>(null)
  const [invalid, setInvalid] = useState(false)
  const q = query.trim().toLocaleLowerCase()
  const spans = useMemo(() => takes(words), [words])
  const matches = spans.map((take, index) => ({ ...take, index }))
    .filter((t) => !q || t.words.map((w) => w.w).join(' ').toLocaleLowerCase().includes(q))
  const apply = (items: Word[], cut: boolean) => {
    const next = new Set(kept)
    for (const w of items) {
      if (cut) next.delete(w.id)
      else next.add(w.id)
    }
    if (!next.size) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    keep(next)
  }
  const toggleWord = (at: number, range: boolean) => {
    const first = anchor.current
    if (range && first !== null) {
      // Extend the last click's action to the new endpoint, including both words.
      const selection = words.slice(Math.min(at, first), Math.max(at, first) + 1)
      apply(selection, !kept.has(words[first].id))
    } else {
      apply([words[at]], kept.has(words[at].id))
      anchor.current = at
    }
  }
  const gap = project.cut?.gapCap ?? .25
  return (
    <div className="stack cut-panel">
      <div className="cut-controls">
        <label className="toggle">
          <input type="checkbox" checked={isMirrored(project)}
            onChange={(e) => update('sources', withMirror(project.sources, e.target.checked))} data-testid="mirror-on" />
          Flip picture (it's mirrored)
        </label>
        <label className="row">
          Pauses
          <select className="filter" aria-label="Pause length" value={gap} data-testid="gap-cap"
            onChange={(e) => update('cut', { ...(project.cut ?? { keep: [] }), gapCap: Number(e.target.value) })}>
            <option value={.12}>Tight · 0.12s</option>
            <option value={.25}>Natural · 0.25s</option>
            <option value={.5}>Relaxed · 0.5s</option>
            {![.12, .25, .5].includes(gap) && <option value={gap}>{gap}s</option>}
          </select>
        </label>
      </div>
      <p className="muted">Click a word to cut or restore it. Shift-click another word to extend the change. Times refer to the original takes.</p>
      <div className="row cut-search">
        <SearchBox value={query} set={setQuery} label="Find in the original" id="find-speech" />
        <span className="spacer" />
        <span className="muted-sm">{kept.size} of {words.length} kept</span>
      </div>
      {invalid && <p role="alert" className="banner error">Keep at least one word.</p>}
      {warning && <p className="banner" role="status">{warning}</p>}
      <div className="words" data-testid="words">
        {!matches.length && <p className="muted-sm">{q ? 'No matching words.' : 'No transcript available for this project.'}</p>}
        {matches.map((take) => {
          const total = take.words.reduce((n, w) => n + Number(kept.has(w.id)), 0)
          const all = total === take.words.length
          return (
            <section key={take.index} className="take">
              <div className="take-label">
                <span>Take {take.index + 1}</span>
                <span className="source-time">{timecode(take.words[0].s, true)}</span>
                <span className="spacer" />
                <button className="btn small ghost" onClick={() => { anchor.current = null; apply(take.words, all) }}>
                  <Icon name={all ? 'scissors' : 'undo'} size={14} /> {all ? 'Cut take' : 'Restore take'}
                </button>
              </div>
              <p>
                {take.words.map((w, i) => (
                  <button key={w.id}
                    className={`word${kept.has(w.id) ? '' : ' cut'}${q && w.w.toLocaleLowerCase().includes(q) ? ' match' : ''}`}
                    title={kept.has(w.id) ? 'Cut this word' : 'Restore this word'} aria-pressed={kept.has(w.id)}
                    onClick={(e) => toggleWord(take.start + i, e.shiftKey)}>
                    {w.w}
                  </button>
                ))}
              </p>
            </section>
          )
        })}
      </div>
    </div>
  )
}
