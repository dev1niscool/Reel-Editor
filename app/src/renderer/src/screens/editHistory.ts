import type { ProjectJson } from '../../../shared/api'

export type Draft = { patch: Partial<ProjectJson>; kept: Set<string> }
export type History = { past: Draft[]; current: Draft; future: Draft[]; field?: string }
export type HistoryAction =
  | { type: 'undo' | 'redo' | 'saved' }
  | { type: 'cut'; kept: Set<string> }
  | { type: 'intro'; selection: NonNullable<ProjectJson['music']>; seconds: number }
  | { type: 'set'; key: keyof ProjectJson; value: unknown; field?: string }

export function startHistory(ids: string[]): History {
  return { past: [], current: { patch: {}, kept: new Set(ids) }, future: [] }
}

/** Keep the full adjustment in one history across tabs. Continuous slider/text input coalesces into a step. */
export function editHistory(h: History, action: HistoryAction): History {
  const { past, current, future } = h
  switch (action.type) {
    case 'undo':
      if (!past.length) return h
      return { past: past.slice(0, -1), current: past.at(-1)!, future: [current, ...future] }
    case 'redo':
      if (!future.length) return h
      return { past: [...past, current], current: future[0], future: future.slice(1) }
    case 'saved':
      return { past: [], current: { ...current, patch: {} }, future: [] }
    case 'intro': {
      // A song analysis may finish on another tab or after undo. Enrich exactly the selection
      // it belongs to. Any manual edit creates a new music object and takes precedence.
      if (!(action.seconds > 0) || !Number.isFinite(action.seconds)) return h
      const music = { ...action.selection, startAt: action.seconds }
      const apply = (d: Draft): Draft => d.patch.music === action.selection
        ? { ...d, patch: { ...d.patch, music } } : d
      return { ...h, past: past.map(apply), current: apply(current), future: future.map(apply) }
    }
    case 'cut':
      return { past: [...past.slice(-99), current], current: { ...current, kept: action.kept }, future: [] }
    case 'set': {
      const merge = !!action.field && h.field === action.field
      return {
        past: merge ? past : [...past.slice(-99), current],
        current: { ...current, patch: { ...current.patch, [action.key]: action.value } },
        future: [],
        field: action.field
      }
    }
  }
}
