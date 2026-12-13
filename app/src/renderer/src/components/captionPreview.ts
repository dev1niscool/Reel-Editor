import type { ProjectJson, Word } from '../../../shared/api'
import { activeWord } from './wordTiming'

type Captions = NonNullable<ProjectJson['captions']>
type Token = Pick<Word, 'w' | 's' | 'e'>

/** Project units match the 1080-wide canvas used by the engine. */
export interface SubtitleLook {
  size: number
  position: number
  color: string
  outlineColor: string
  outline: number
  box: boolean
  highlightColor: string | null
  pop: boolean
}

export interface CaptionPreview {
  look: SubtitleLook
  text: string
  at: number
  source?: string
  mirrored: boolean
  focus: number
  words: Token[]
  replay: number
  reduced: boolean
}

export const isYellow = (color: string) => /^#(?:FFD60A|FFD54A)$/i.test(color)
export const defaultHighlight = (text: string) => isYellow(text) ? '#66EFC3' : '#FFD54A'

export function lookFromStyle(st: Record<string, unknown> = {}): SubtitleLook {
  const highlight = st.highlightColor
  return {
    size: Number(st.size ?? 105),
    position: Number(st.position ?? .75),
    color: String(st.color ?? '#FFFFFF'),
    outlineColor: String(st.outlineColor ?? '#000000'),
    outline: Number(st.outline ?? 8),
    box: !!st.box,
    highlightColor: typeof highlight === 'string' && /^#[a-f0-9]{6}$/i.test(highlight) ? highlight.toUpperCase() : null,
    pop: st.pop === true
  }
}

/** A hold between words keeps the line visible but has no active word. Last start wins a tie. */
export function spokenAt(words: Token[], seconds: number): number {
  for (let i = words.length - 1; i >= 0; i--) {
    if (seconds >= words[i].s) return seconds < words[i].e ? i : -1
  }
  return -1
}

const bare = (text: string) => text.trim().replace(/^["'(\[¿¡]+|[.,!?;:"')\]…]+$/g, '').toLowerCase()
const sentenceEnd = (text: string) => /[.!?…]["')\]]*$/.test(text)
const unit = /^(?:days?|hours?|minutes?|seconds?|weeks?|months?|years?|users?|people|posts?|followers?|dollars?|percent|matches|date|dates|bucks|k|times|views|likes|words|steps|things|ways|reasons)$/
const isNumber = (text: string) => /^[$€£]?\d[\d,]*(\.\d+)?[%kKmM]?$/.test(bare(text))

/** Phrase replacements share their original time span. A later single-word fix can't alter them. */
function corrected(words: Token[], fixes: Captions['corrections'] = []): Token[] {
  if (!fixes.length) return words
  const rules = fixes.filter((f) => f.from.trim()).map((f) => ({
    from: f.from.trim().split(/\s+/).map(bare),
    to: f.to.trim().split(/\s+/).filter(Boolean)
  }))
  const phrases = rules.filter((rule) => rule.from.length !== 1 || rule.to.length !== 1)
  const singles = new Map(rules.filter((rule) => rule.from.length === 1 && rule.to.length === 1).map((r) => [r.from[0], r.to[0]]))
  const out: Token[] = []
  for (let i = 0; i < words.length; i++) {
    const current = words[i]
    const phrase = phrases.find((r) => r.from.every((w, k) => words[i + k] && bare(words[i + k].w) === w))
    if (phrase) {
      const first = i
      const equal = phrase.from.length === phrase.to.length
      i += phrase.from.length - 1
      const tail = words[i].w.match(/[.,!?;:"')\]…]+$/)?.[0] ?? ''
      const step = (words[i].e - current.s) / Math.max(1, phrase.to.length)
      phrase.to.forEach((w, k) => out.push({
        w: k === phrase.to.length - 1 && !/[.,!?;:"')\]…]$/.test(w) ? w + tail : w,
        s: equal ? words[first + k].s : current.s + k * step,
        e: equal ? words[first + k].e : current.s + (k + 1) * step
      }))
    } else {
      const w = current.w.replace(/[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)?/u, (core) => {
        const base = core.split(/['’]/)[0]
        return singles.get(core.toLowerCase()) ?? ((singles.get(base.toLowerCase()) ?? base) + core.slice(base.length))
      })
      out.push({ ...current, w })
    }
  }
  return out
}

const counts = new Map(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety'
    .split(' ').map((text, i) => [text, i < 20 ? i : 20 + (i - 20) * 10])
)

function numberTokens(words: Token[]) {
  const out: Token[] = []
  for (let i = 0; i < words.length; i++) {
    const token = { ...words[i] }
    const core = bare(token.w)
    const [tens, ones] = core.split('-')
    let value = counts.get(tens)
    const previous = out.at(-1)?.w
    if (core === 'one') {
      const ordinal = /^(?:number|step|day|part|rule|tip|chapter|level|round|reason|top|season|episode|week|phase|lesson|page)$/
      const listItem = (!previous || sentenceEnd(previous)) && /one[.,:]/i.test(token.w)
      if ((!ordinal.test(bare(previous ?? '')) && !listItem) || bare(words[i + 1]?.w ?? '') === 'of') value = undefined
    }
    if (value !== undefined && value >= 20) {
      const next = words[i + 1]
      const digit = counts.get(ones ?? bare(next?.w ?? ''))
      if (digit && digit < 10 && (ones || /[a-z]$/i.test(token.w))) {
        value += digit
        if (!ones) {
          token.e = next.e
          token.w += next.w.slice(bare(next.w).length)
          i++
        }
      } else if (ones) value = undefined
    } else if (ones) value = undefined
    if (value !== undefined) {
      const index = token.w.toLowerCase().indexOf(core)
      token.w = token.w.slice(0, index) + value + token.w.slice(index + core.length)
    }
    const next = words[i + 1]
    if (next && /^[$€£]?\d(?:[\d,.]*\d)?$/.test(token.w) && /^(?:%|percent)$/i.test(bare(next.w))) {
      token.w += next.w.replace(/^(?:%|percent)/i, '%')
      token.e = next.e
      i++
    }
    out.push(token)
  }
  return out
}

/** The rendered word clock is authoritative. For an unsaved cut, preserve the timing of
 * adjacent words and approximate only the new joins, keeping the current word in view. */
export function captionClock(raw: Word[], output: Word[] | undefined, order: string[] | undefined, playhead: number) {
  const source = new Map(raw.map((w) => [w.id, w]))
  if (output?.length && !order) return { source, words: output, timed: true, playhead }
  const original = new Map(raw.map((w, i) => [w.id, i]))
  const rendered = new Map(output?.map((w, i) => [w.id, i]))
  const words: Word[] = []
  for (const id of order ?? raw.map((w) => w.id)) {
    const w = source.get(id)
    if (!w) continue
    const prev = words.at(-1)
    const index = rendered.get(id)
    let gap = 0
    if (prev) {
      if (output && index !== undefined && index > 0 && output[index - 1].id === prev.id) {
        gap = output[index].s - output[index - 1].e
      } else if (prev.source === w.source && original.get(prev.id)! + 1 === original.get(id)) {
        gap = w.s - source.get(prev.id)!.e
      } else gap = .08
    }
    const s = (prev?.e ?? 0) + Math.max(0, gap)
    words.push({ ...w, s, e: s + Math.max(0, w.e - w.s) })
  }

  // If the selected word was cut, show the next retained word or the last one left.
  let cursor = 0
  if (output?.length && words.length) {
    const pos = activeWord(output, playhead)
    const focused = output[pos]
    const occurrence = words.find((w) => w.id === focused.id)
    cursor = occurrence
      ? occurrence.s + Math.max(0, Math.min(playhead - focused.s, occurrence.e - occurrence.s))
      : (words.find((w) => (rendered.get(w.id) ?? -1) > pos) ?? words[words.length - 1]).s
  }
  return { source, words, timed: false, playhead: cursor }
}

type Cue = { text: string; s: number; words: Token[] }

/** Match captions.py's grouping from the start of the edited timeline, including when
 * a cue contains words from two different takes. Tokens within a cue use its local clock. */
export function captionCues(clock: Word[], maxWords: number, letterCase: unknown,
  corrections: Captions['corrections'], digits = true): Cue[] {
  const input: Token[] = []
  for (const word of clock) {
    if (!/[\p{L}\p{N}%]/u.test(word.w)) continue
    const last = input.at(-1)
    if (last && /^\$?\d+$/.test(last.w) && /^,\d{3}/.test(word.w)) {
      last.w += word.w.trim()
      last.e = word.e
    } else input.push({ w: word.w.trim(), s: word.s, e: word.e })
  }
  const fixed = corrected(input, corrections)
  const tokens = digits ? numberTokens(fixed) : fixed
  if (!tokens.length) ['Your', 'words', 'here'].forEach((w, i) => tokens.push({ w, s: i * .35, e: (i + 1) * .35 }))
  const limit = Math.min(12, Math.max(1, maxWords || 3))
  const cues: Cue[] = []
  for (const token of tokens) {
    let cue = cues.at(-1)
    const last = cue?.words.at(-1)
    const count = cue?.words.length ?? 0
    const keepNumber = last && count === limit && (isNumber(token.w) || isNumber(last.w) && unit.test(bare(token.w)))
    if (!cue || !last || sentenceEnd(last.w) || token.s - cue.s - last.e > .8 || (count >= limit && !keepNumber)) {
      cue = { words: [], text: '', s: token.s }
      cues.push(cue)
    }
    cue.words.push({ w: token.w, s: token.s - cue.s, e: token.e - cue.s })
  }
  for (const cue of cues) {
    const words = cue.words
    words[0].w = words[0].w.replace(/^[(\[{"¿¡]+/, '')
    words[words.length - 1].w = words[words.length - 1].w.replace(/[.,!?;:)\]}"…]+$/, '')
    for (const word of words) {
      if (letterCase === 'upper' || !letterCase) word.w = word.w.toUpperCase()
      else if (letterCase === 'lower') word.w = word.w.toLowerCase()
      else if (letterCase === 'title') word.w = word.w.charAt(0).toUpperCase() + word.w.slice(1)
    }
    cue.text = words.map((w) => w.w).join(' ')
  }
  return cues
}

/** A paused caption highlights the word at the playhead. In a gap, hold the closest spoken
 * word in the preceding cue. Map its exact occurrence to the source, never to a rendered URL. */
export function cueAt(clock: ReturnType<typeof captionClock>, cues: Cue[], cursor: number) {
  const index = activeWord(cues, cursor)
  const cue = cues[index]
  const at = Math.max(cue.s, Math.min(cursor, cue.s + cue.words[cue.words.length - 1].e))
  const focus = activeWord(cue.words, at - cue.s)
  const rendered = clock.words[activeWord(clock.words, at)]
  const raw = rendered && clock.source.get(rendered.id)
  const timestamp = raw ? raw.s + Math.min(raw.e - raw.s, Math.max(0, at - rendered.s)) : .25
  return {
    index, words: cue.words, text: cue.text, focus,
    at: timestamp, source: raw?.source ?? rendered?.source
  }
}

/** URLs are generated and validated by main. An absent second take must never use the first. */
export function rawFrame(source: string | undefined, firstId: string | undefined,
  firstUrl: string | null, urls: Record<string, string> | undefined): string | null {
  const id = source || firstId
  if (id && urls && Object.hasOwn(urls, id) && typeof urls[id] === 'string') return urls[id]
  return id === firstId ? firstUrl : null
}

// Montserrat SemiBold's unitsPerEm / (OS/2 winAscent + winDescent), as used by libass.
export const CAPTION_EM = 1000 / (1109 + 453)
export const ENGINE_WIDTH = 1080

/** Like captions.fit, shrink one line or choose the most balanced two-line split. */
export function fitCaption(text: string, base: number, outline: number, measure: (line: string) => number) {
  const safe = ENGINE_WIDTH * (1 - 2 * .065)
  const width = (line: string) => measure(line) + 2 * outline
  let widest = width(text)
  let split = -1
  if (widest * .62 > safe && text.includes(' ')) {
    const words = text.split(' ')
    for (let k = 1; k < words.length; k++) {
      const w = Math.max(width(words.slice(0, k).join(' ')), width(words.slice(k).join(' ')))
      if (w < widest) { split = k; widest = w }
    }
  }
  return { split, size: Math.max(10, Math.floor(base * Math.min(1, safe / widest))) }
}
