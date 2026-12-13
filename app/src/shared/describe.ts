// "Version 3: bigger yellow subtitles, moved up." Says in plain words what an "Edit it myself"
// change did, so the chat and the version buttons mean something. Keep free of Node and DOM imports.
import type { DropResult, ProjectJson } from './api'
import { isMirrored } from './mirror'

type Style = Record<string, unknown>

const size = (s: Style): number => Number(s.size ?? 105)
const pos = (s: Style): number => Number(s.position ?? 0.75)
// Keep recognized command and swatch colors human-readable. The custom color picker
// can supply millions of other values that must never be labelled as a preset.
const colors = new Map([
  ['#FFFFFF','white'], ['#FFD60A','yellow'], ['#FFD54A','yellow'], ['#FFD45A','yellow'],
  ['#FFFF00','yellow'], ['#FF9C41','orange'], ['#FF93CE','pink'], ['#FF694C','coral'],
  ['#FF5252','red'], ['#6DE59B','green'], ['#63EAC7','mint'], ['#67EAF7','cyan'],
  ['#6BB5FF','blue'], ['#BB9AFF','purple'], ['#000000','black']
])
const hex = (value: unknown): string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : ''
const look = (s: Style) => s.box ? 'box' : hex(s.color) || '#FFFFFF'
const name = (p: string | null | undefined): string =>
  (p ?? '').split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() ?? ''

function subtitles(before: ProjectJson['captions'], after: ProjectJson['captions']): string[] {
  if (!after) return []
  if (before?.enabled !== false && after.enabled === false) return ['no subtitles']
  if (before?.enabled === false && after.enabled !== false) return ['subtitles back on']
  const a = (before?.style ?? {}) as Style
  const b = (after.style ?? {}) as Style
  const words: string[] = []
  if (size(b) > size(a)) words.push('bigger')
  if (size(b) < size(a)) words.push('smaller')
  const lb = look(b)
  const color = lb === 'box' ? 'boxed' : colors.get(lb)
  if (lb !== look(a) && color) words.push(color)
  const out: string[] = []
  if (words.length) out.push(`${words.join(' ')} subtitles`)
  if (lb !== look(a) && !color) out.push('custom subtitle color')
  if (lb === 'box' && look(a) === 'box' && hex(a.color) !== hex(b.color)) out.push('changed subtitle color')
  const active = hex(b.highlightColor)
  if (hex(a.highlightColor) !== active) {
    const shade = colors.get(active)
    out.push(active ? 'highlighted spoken words' + (shade ? ' in ' + shade : '') : 'word highlighting off')
  }
  if (!!a.pop !== !!b.pop) out.push(b.pop ? 'pop-in captions' : 'pop-in off')
  const cases = new Map([['lower','lowercase'], ['upper','uppercase'], ['title','title case'], ['as-is','original case']])
  const mode = String(b.case ?? 'upper')
  if (mode !== (a.case ?? 'upper') && cases.has(mode)) out.push(cases.get(mode) + ' captions')
  const count = Number(b.maxWords ?? 3)
  if (count !== Number(a.maxWords ?? 3) && Number.isInteger(count) && count > 0 && count <= 12)
    out.push(count === 1 ? 'one word at a time' : `up to ${count} words per caption`)
  if (pos(b) < pos(a) - 0.01) out.push(out.length ? 'moved up' : 'subtitles moved up')
  if (pos(b) > pos(a) + 0.01) out.push(out.length ? 'moved down' : 'subtitles moved down')
  const fixes = (after.corrections?.length ?? 0) - (before?.corrections?.length ?? 0)
  if (fixes > 0) out.push(fixes === 1 ? 'fixed a word' : `fixed ${fixes} words`)
  return out
}

/** A short lower-case phrase, or '' if nothing visible changed. `cutDelta` = words brought back (+) or cut (-). */
export function describeChange(before: ProjectJson, patch: Partial<ProjectJson>, cutDelta = 0): string {
  const parts: string[] = []
  if (patch.sources && isMirrored({ sources: patch.sources }) !== isMirrored(before)) {
    parts.push(isMirrored({ sources: patch.sources }) ? 'flipped the picture' : 'picture back the way you filmed it')
  }
  if (cutDelta > 0) parts.push(cutDelta === 1 ? 'brought back a word' : `brought back ${cutDelta} words`)
  if (cutDelta < 0) parts.push(cutDelta === -1 ? 'cut a word' : `cut ${-cutDelta} words`)
  if (patch.captions) parts.push(...subtitles(before.captions, patch.captions))
  if (patch.music) {
    const m = patch.music
    if (m.enabled === false || !m.track) {
      if (before.music?.enabled && before.music.track) parts.push('no music')
    } else {
      const same = m.track === before.music?.track && before.music?.enabled === true
      if (!same) parts.push(`new song "${name(m.track)}"`)
      if (same && m.level && m.level !== before.music?.level) parts.push(m.level === 'quiet' ? 'quieter music' : 'music volume changed')
      const offset = Math.round(Number(m.startAt ?? 0) * 100) / 100
      if (Number.isFinite(offset) && offset >= 0 && offset !== (same ? Math.round((before.music?.startAt ?? 0) * 100) / 100 : 0))
        parts.push(offset ? `music starts at ${offset}s` : 'music starts at the beginning')
      if (!!m.loop !== (same && !!before.music?.loop)) parts.push(m.loop ? 'looped music' : 'music loop off')
    }
  }
  if (patch.broll) {
    const n = patch.broll.length - (before.broll?.length ?? 0)
    if (n > 0) parts.push(n === 1 ? 'added a picture' : `added ${n} pictures`)
    if (n < 0) parts.push(n === -1 ? 'removed a picture' : `removed ${-n} pictures`)
  }
  if (patch.cover) {
    if ((patch.cover.text ?? null) !== (before.cover?.text ?? null)) parts.push(patch.cover.text ? 'new words on the cover' : 'no words on the cover')
    else if (patch.cover.atSourceTime !== before.cover?.atSourceTime) parts.push('new cover')
  }
  return parts.join(', ')
}

/** "Version 3: bigger yellow subtitles, moved up." */
export function versionMessage(version: number, change: string): string {
  return change ? `Version ${version}: ${change}.` : `Version ${version} is ready.`
}

// ---- what happened to files added to the Library ----------------------------------------------

const NOUN: Record<string, [string, string]> = {
  raw: ['video of you', 'videos of you'],
  broll: ['extra clip', 'extra clips'],
  music: ['song', 'songs'],
  images: ['picture', 'pictures'],
  exports: ['finished video', 'finished videos']
}

function why(r: DropResult): string {
  const reason = r.reason ?? ''
  if (/folder/i.test(reason)) return 'a folder'
  if (/find|open|read/i.test(reason) && !/video, song or picture/i.test(reason)) return "I couldn't open it"
  return 'not a video, song or picture'
}

function and(list: string[]): string {
  return list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

/** "Added 1 song and 1 picture. Skipped notes.txt (not a video, song or picture)." */
export function describeSorted(results: DropResult[]): string {
  const count = new Map<string, number>()
  const skipped: string[] = []
  for (const r of results) {
    if (r.bin) count.set(r.bin, (count.get(r.bin) ?? 0) + 1)
    else skipped.push(`${r.name} (${why(r)})`)
  }
  const added = [...count].map(([bin, n]) => {
    const [one, many] = NOUN[bin] ?? ['file', 'files']
    return `${n} ${n === 1 ? one : many}`
  })
  const out: string[] = []
  if (added.length) out.push(`Added ${and(added)} to your Library.`)
  if (skipped.length) out.push(`Skipped ${and(skipped)}.`)
  return out.join(' ')
}
