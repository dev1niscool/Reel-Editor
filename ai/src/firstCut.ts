import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import type { Project, Transcript, Word } from './project'
import { spokenToken, visibleWords } from './localWriting'
import { resolveAsset, type ToolContext } from './tools'

export type FirstCut = { style: 'natural' | 'story' | 'punchy'; score: boolean; visuals?: boolean; imageSources?: 'commons' | 'all' }

/** This object crosses IPC and can also come from an interrupted project. Copy only known fields. */
export function readFirstCut(input: unknown): FirstCut | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const { style, score, visuals, imageSources } = input as Record<string, unknown>
  if (typeof score !== 'boolean' || (style !== 'natural' && style !== 'story' && style !== 'punchy')) return null
  if (visuals !== undefined && typeof visuals !== 'boolean') return null
  if (imageSources !== undefined && imageSources !== 'commons' && imageSources !== 'all') return null
  return { style, score, ...(visuals !== undefined ? {visuals} : {}), ...(visuals && imageSources ? {imageSources} : {}) }
}

// A local user may have had a file with the same name before the starter scores were copied.
// Never use unrelated audio or scans of a creator's music library to fill an empty soundtrack.
export const scoreHashes = {
  'Paper Planes': '902ab319aec62975a1bcd631e9e2c3ba80a1cf741413f9837c47e56039873e79',
  'Afterglow': 'f0c9383a52c352f64228060a0e4a99ccfc449391a44c986ce1f0040ccf2f5fe8',
  'Night Drive': '340b307c2dfae11e5f0e2235674ad6ba514cb36a564ef84383f6e825452a5129'
}
export type ScoreName = keyof typeof scoreHashes
type Song = ScoreName

/** Use predictable alternative names so an existing personal track remains untouched. */
export function scoreNames(title: ScoreName): string[] {
  return [title + '.mp3', title + ' (Reel Editor).mp3',
    ...Array.from({length:8}, (_,i) => title + ' (Reel Editor ' + (i+2) + ').mp3')]
}
const topics: Record<Song, Set<string>> = {
  'Paper Planes': new Set(('gentle quiet breathe breathing calm relax slow morning peaceful mindful mindfulness journal sleep soft ' +
    'home kitchen baking recipe coffee tea sketch drawing art piano practice healing rest garden book reading patient patience').split(' ')),
  Afterglow: new Set(('travel journey ocean coast sea wave waves sunset dawn sunrise sky road trip hike hiking explore mountain ' +
    'mountains forest sunshine sun summer beach friends light beautiful discover discovery adventure memory memories').split(' ')),
  'Night Drive': new Set(('night city race racing sprint run speed quick fast faster fastest challenge launch win winning gym train training ' +
    'fitness workout workouts energy hype competition sport score team build hack drive racecar bike jump dance festival').split(' '))
}

const profiles = {
  natural: { gap:.48, size:84, maxWords:4, casing:'as-is', song:'Paper Planes' },
  story: { gap:.25, size:94, maxWords:3, casing:'upper', song:'Afterglow' },
  punchy: { gap:.12, size:105, maxWords:2, casing:'upper', song:'Night Drive' }
} as const

/** Rank the 80/100/125 BPM arrangements on the actual take. Pace is useful even when
 * the transcript has no English topic cues. Repetition alone shouldn't pick the score. */
export function scoreOrder(words: Word[], style: FirstCut['style']): Song[] {
  const terms = new Set<string>()
  let speech = 0
  let count = 0
  let previous: Word | undefined
  for (const word of words) {
    const token = spokenToken(word.w)
    if (!token || !(word.e > word.s)) continue
    terms.add(token)
    count++
    speech += word.e - word.s
    if (previous?.source === word.source) speech += Math.min(.35, Math.max(0,word.s - previous.e))
    previous = word
  }
  const wpm = count >= 8 && speech > 0 ? count * 60 / speech : 0
  const tempo: Song | null = !wpm ? null : wpm < 118 ? 'Paper Planes' : wpm > 181 ? 'Night Drive' : 'Afterglow'
  const rank = (song: Song) => {
    let points = profiles[style].song === song ? 1 : 0
    if (tempo === song) points += 2
    for (const term of topics[song]) if (terms.has(term)) points += 4
    return points
  }
  return (Object.keys(scoreHashes) as Song[]).sort((a,b) => rank(b)-rank(a))
}

async function selectScore(ctx: ToolContext, order: Song[]) {
  for (const song of order) for (const name of scoreNames(song)) {
    try {
      const file = resolveAsset(ctx,'Library/Music/'+name,'music')
      if (!file) continue
      const stat = await lstat(file.abs)
      if (!stat.isFile() || stat.size > 1024 * 1024) continue
      const digest = createHash('sha256').update(await readFile(file.abs)).digest('hex')
      if (digest === scoreHashes[song]) return file.ref
    } catch {
      // Deleted, replaced or inaccessible scores are optional. A voice-only edit is still usable.
    }
  }
  return null
}

/** Called only for a new assembly. Later notes and manual edits always own these settings. */
export async function directFirstCut(ctx: ToolContext, p: Project, t: Transcript): Promise<FirstCut | null> {
  const selection = readFirstCut(p.firstCut)
  if (!selection || p.version > 0) return null
  const recipe = profiles[selection.style]
  p.cut.gapCap = recipe.gap
  p.captions.style = {
    ...p.captions.style, size:recipe.size, maxWords:recipe.maxWords, case:recipe.casing, position:.7,
    highlightColor:selection.style === 'punchy' ? '#FFD54A' : null, pop:selection.style === 'punchy'
  }
  const track = selection.score ? await selectScore(ctx,scoreOrder(visibleWords(p,t),selection.style)) : null
  p.music = {
    ...p.music, enabled: !!track, track, startAt:0, loop:!!track,
    level:'under-voice', fadeOut:1.2, automation:[]
  }
  ctx.state.changed.add('captions')
  if (track) ctx.state.changed.add('music')
  return selection
}

export function firstCutPrompt(choice: FirstCut) {
  return [
    'The creator selected the ' + choice.style + ' pace for this first cut.',
    'The pause limit, caption preset and soundtrack are already applied locally.',
    'Keep these settings. Skip the music step, including listing music. Do not change the pause limit.',
    'Only change the caption style for an explicit saved preference.'
  ].join(' ')
}
