import type { LibraryBin, LibraryFile, ProjectJson, Word } from './api'
import { keptIds, rangesKeepingOrder } from './cut'

type Overlay = NonNullable<ProjectJson['broll']>[number]
export type VisualAsset = { file: LibraryFile; path: string; video: boolean }
export type VisualPick = { asset: VisualAsset; phrase: string; seconds: number; anchor: Overlay['anchor'] }

/** Use only media already in these two Library bins. Never derive a path from transcript text. */
export function visualAssets(bins: LibraryBin[]): VisualAsset[] {
  const out: VisualAsset[] = []
  for (const key of ['images', 'broll']) {
    const bin = bins.find(b => b.key === key)
    if (!bin) continue
    const video = key === 'broll'
    const ext = video ? /\.(mp4|mov|m4v|mkv|webm|avi|mts)$/i : /\.(png|jpe?g|webp|gif|heic)$/i
    for (const file of bin.files) {
      if (!ext.test(file.name) || /(^\.|[\\/:\x00-\x1f])/.test(file.name) || !file.size) continue
      out.push({ file, video, path: (video ? 'Library/B-roll/' : 'Library/Images/') + file.name })
    }
  }
  return out
}

const common = new Set((
  'the and but for with from that this these those there here when then now how what where why who ' +
  'are was were has had have did does can could will would should your you our his her she they their them ' +
  'some all one two just like only into out about through under over more very really not too also see ' +
  'img dsc mov jpg jpeg png webp photo video clip image footage broll commons edit copy final'
).split(' '))
const tokens = (s: string) => s.normalize('NFKC').toLowerCase().replaceAll('’', "'")
  .match(/[\p{L}\p{N}\p{M}]+(?:'[\p{L}\p{N}\p{M}]+)*/gu) ?? []
const meaningful = (s: string) => !common.has(s) && (/\p{L}{3}/u.test(s) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(s))

// An unsaved cut has no rendered timeline yet. Approximate the engine's capped pauses in
// output order, and tell the creator the times are estimates. Anchors always use word IDs.
function outputWords(transcript: Word[], index: Map<string, number>, kept: Word[], cut: ProjectJson['cut'], rendered?: Word[]) {
  const selected = new Set(kept.map(w => w.id))
  const ids = keptIds(transcript, cut?.keep)
  const unchanged = new Set(ids).size === selected.size && ids.every(id => selected.has(id))
  if (unchanged && rendered?.length === ids.length && rendered.every((w, i) =>
    w.id === ids[i] && Number.isFinite(w.s) && Number.isFinite(w.e) && w.s >= 0 && w.e >= w.s)) {
    return { words: rendered, estimated: false }
  }
  const order = unchanged ? ids : keptIds(transcript, rangesKeepingOrder(transcript, cut?.keep, selected))
  const cap = cut?.gapCap ?? 0.25
  let end = 0
  const words = order.map((id, i) => {
    const position = index.get(id)!
    const w = transcript[position]
    const prev = transcript[position - 1]
    const gap = Math.max(0, w.s - (prev && prev.source === w.source ? prev.e : 0))
    // At a splice, count only silence bordering the cut. The deleted speech contributes nothing.
    let pause = Math.min(gap, 0.1)
    if (i > 0) {
      const continuous = prev?.id === order[i - 1] && prev.source === w.source
      pause = continuous
        ? (gap > cap + (cut?.minSaving ?? 0.08) ? cap : gap)
        : Math.min(0.08, cap) + Math.min(gap, Math.max(0, cap - 0.08))
    }
    const s = end + pause
    end = s + Math.max(0, w.e - w.s)
    return { ...w, s, e: end }
  })
  return { words, estimated: true }
}

type Window = { start: number; end: number }
// Mirror the default lead and minimum picture hold in reelengine/broll.py. Give every
// suggestion at least 2.5 seconds between starts, including a visual the creator added.
function windowAt(start: Word, last: Word, item?: Overlay & { leadIn?: number }): Window {
  const at = Math.max(0, start.s - (item?.leadIn ?? 0.13))
  const hold = item?.params?.hold
  // Existing items may include animations with up to 350 ms of extra time on screen.
  const tail = item ? 0.35 : 0.05
  return { start: at, end: Math.max(at + (typeof hold === 'number' ? hold : 2), last.e + tail) }
}

/** Local suggestions only. Prefer longer exact phrases, then the most specific filename. */
export function visualPicks(transcript: Word[], kept: Word[], cut: ProjectJson['cut'], rendered: Word[] | undefined,
  assets: VisualAsset[], overlays: Overlay[]) {
  const index = new Map(transcript.map((w, i) => [w.id, i]))
  const { words, estimated } = outputWords(transcript, index, kept, cut, rendered)
  const output = new Map<string, Word>()
  for (const word of words) if (!output.has(word.id)) output.set(word.id, word)
  const occupied: Window[] = []
  const used = new Set(overlays.map(b => b.asset))
  for (const item of overlays) {
    const a = index.get(item.anchor.from)
    const b = index.get(item.anchor.to)
    if (a === undefined || b === undefined) continue
    const active = transcript.slice(Math.min(a, b), Math.max(a, b) + 1)
      .map(w => output.get(w.id)).filter((w): w is Word => !!w).sort((x, y) => x.s - y.s)
    if (active.length) occupied.push(windowAt(active[0], active.at(-1)!, item))
  }

  const files = new Map<string, { asset: VisualAsset; extra: number }>()
  for (const asset of assets) {
    if (used.has(asset.path)) continue
    const stem = asset.file.name.replace(/\.[^.]+$/, '').replace(/^(?:Commons|Flickr|NASA|iNaturalist) (.+) - [\da-f]{8}$/i, '$1')
    const parts = tokens(stem)
    for (let i = 0; i < parts.length; i++) {
      for (let n = 1; n <= 4 && i + n <= parts.length; n++) {
        const part = parts.slice(i, i + n)
        if (!part.some(meaningful) || common.has(part[0]) || common.has(part.at(-1)!)) continue
        const phrase = part.join(' ')
        const extra = parts.length - n
        if (extra < (files.get(phrase)?.extra ?? Infinity)) files.set(phrase, { asset, extra })
      }
    }
  }

  // Never span a removed word, a reordered take or a second occurrence of the same anchor.
  const next = (i: number) => {
    const a = words[i], b = words[i + 1]
    const position = index.get(a.id)!
    return b && output.get(b.id) === b && position + 1 === index.get(b.id) &&
      transcript[position].source === transcript[position + 1].source &&
      b.s >= a.s && b.s - a.e < 0.7 && !/[.!?。！？]$/.test(a.w)
  }
  const candidates: { i: number; last: number; asset: VisualAsset; extra: number; term: string }[] = []
  words.forEach((first, i) => {
    if (output.get(first.id) !== first) return
    let term = ''
    for (let j = i; j < words.length && j < i + 4 && words[j].e - first.s <= 2; j++) {
      term += (j === i ? '' : ' ') + tokens(words[j].w).join(' ')
      const file = files.get(term)
      if (file) candidates.push({ i, last: j, ...file, term })
      if (!next(j)) break
    }
  })
  candidates.sort((a, b) => (b.last - b.i) - (a.last - a.i) || a.extra - b.extra || a.i - b.i)
  const picks: VisualPick[] = []
  const terms = new Set<string>()
  for (const { i, last, asset, term } of candidates) {
    if (used.has(asset.path) || terms.has(term)) continue
    const first = words[i]
    let j = last
    while (j + 1 < i + 6 && next(j) && words[j + 1].e - first.s <= 1.9) j++
    const span = windowAt(first, words[j])
    if (occupied.some(w => Math.abs(w.start - span.start) < 2.5 || (w.start < span.end && span.start < w.end))) continue
    occupied.push(span)
    used.add(asset.path)
    terms.add(term)
    picks.push({
      asset, seconds: first.s, anchor: { from: first.id, to: words[j].id },
      phrase: words.slice(i, last + 1).map(w => w.w).join(' ').replace(/[.,!?;:。！？]+$/, '')
    })
  }
  return { picks: picks.sort((a, b) => a.seconds - b.seconds), estimated }
}
