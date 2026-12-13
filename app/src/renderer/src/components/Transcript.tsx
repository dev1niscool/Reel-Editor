import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Word } from '../../../shared/api'
import { reel, userMessage } from '../api'
import { useNotify } from '../App'
import { SearchBox } from './Browse'
import { Icon } from './icons'
import { IS_MAC, MOD } from './ui'
import { seek, timecode, usePosition } from './Timeline'
import { activeWord, groupWords, type Sentence } from './wordTiming'

type LineProps = {
  group: Sentence; current: number; q: string; video: HTMLVideoElement | null; timed: boolean
}
const Line = memo(function Line({ group, current, q, video, timed }: LineProps) {
  const start = group.words[0].s
  const line = useRef<HTMLDivElement>(null)
  const active = current >= 0
  useEffect(() => {
    if (!active || q || !line.current) return
    const el = line.current
    const box = el.parentElement!
    const top = el.offsetTop - box.scrollTop
    if (top < 0 || top + el.offsetHeight > box.clientHeight) {
      box.scrollTo({ top: el.offsetTop - box.clientHeight * .32, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    }
  }, [active, q])
  if (!timed) return <p className="plain-line">{group.words.map((w) => w.w).join(' ')}</p>
  return (
    <div ref={line} className={active ? 'sentence current' : 'sentence'}>
      <button className="line-time" onClick={() => seek(video, start)} title="Jump to sentence">{timecode(start)}</button>
      <p>
        {group.words.map((word, i) => (
          <button
            key={i} onClick={() => seek(video, word.s)}
            className={i === current ? 'spoken' : q && word.w.toLocaleLowerCase().includes(q) ? 'match' : ''}
            title={'Jump to ' + timecode(word.s, true)} data-testid="spoken-word"
            aria-current={current === i ? 'true' : undefined}
          >{word.w}</button>
        ))}
      </p>
    </div>
  )
})

export function Transcript({
  video, words, timed, editable, onEdit
}: {
  video: HTMLVideoElement | null; words: Word[]; timed: boolean; editable: boolean; onEdit: () => void
}) {
  const notify = useNotify()
  const [query, setQuery] = useState('')
  const q = query.trim().toLocaleLowerCase()
  const sentences = useMemo(() => groupWords(words), [words])
  const lines = useMemo(() => q ? sentences.filter((line) => line.words.map((w) => w.w).join(' ').toLocaleLowerCase().includes(q)) : sentences, [sentences, q])
  const at = usePosition(video)
  const active = timed ? activeWord(words, at) : -1
  useEffect(() => {
    const find = (e: KeyboardEvent) => {
      if ((IS_MAC ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'f' && !document.querySelector('.modal')) {
        e.preventDefault()
        document.querySelector<HTMLInputElement>('#find-speech')?.select()
      }
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [])

  const copy = async () => {
    try {
      const text = sentences.map((g) => g.words.map((w) => w.w).join(' ')).join('\n')
      await reel.app.copyText(text)
      notify('Transcript copied.')
    } catch (e) {
      notify(userMessage(e), 'error')
    }
  }

  return (
    <section className="transcript" data-testid="transcript">
      <header className="section-heading">
        <h2>Transcript</h2>
        <span className="muted-sm">{words.length} {words.length === 1 ? 'word' : 'words'}</span>
        <span className="spacer" />
        <button className="icon-btn" title="Copy transcript" aria-label="Copy transcript" disabled={!words.length} onClick={copy}><Icon name="copy" size={15} /></button>
      </header>
      <div className="find-speech" title={'Find in transcript (' + MOD + 'F)'}>
        <SearchBox value={query} set={setQuery} label="Find words" id="find-speech" />
      </div>
      <div className="speech-lines" key={q}>
        {lines.map((g) => (
          <Line key={g.start} group={g} current={active >= g.start && active < g.start + g.words.length ? active - g.start : -1}
            video={video} q={q} timed={timed} />
        ))}
        {!lines.length && <p className="muted-sm">{q ? 'No matching words.' : 'This version has no transcript.'}</p>}
      </div>
      {editable && <footer>
        <button className="btn" onClick={onEdit} data-testid="edit-myself"><Icon name="scissors" size={16} /> Edit it myself</button>
      </footer>}
    </section>
  )
}
