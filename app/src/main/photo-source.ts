import type { VisualCredit } from '../shared/api'

export interface PhotoCandidate {
  credit: VisualCredit
  mime: 'image/jpeg' | 'image/png'
  preview: string
  download: string
  /** Positive scores are eligible for automatic placement. */
  score: number
}
export type ReadPhotoJson = (url: string, signal: AbortSignal, format?: 'rss') => Promise<unknown>
export type PhotoSearch = (query: string, signal: AbortSignal, readJson: ReadPhotoJson) => Promise<PhotoCandidate[]>
