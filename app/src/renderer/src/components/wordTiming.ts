import type { Word } from '../../../shared/api'

export type Sentence = { start: number; words: Word[] }

/** Use the output index, preserving repeats even when word IDs are identical. */
export function groupWords(words: Word[], limit = 14, maxGap = .75): Sentence[] {
  const sentences: Sentence[] = []
  for (let i = 0; i < words.length; i++) {
    const prev = words[i - 1]
    const current = sentences.at(-1)
    if (!current || current.words.length >= limit || /[?!.。！？]["'’”]?$/u.test(prev.w) ||
      words[i].source !== prev.source || words[i].s - prev.e > maxGap) {
      sentences.push({ start: i, words: [words[i]] })
    } else current.words.push(words[i])
  }
  return sentences
}

/** Follow the previous word in a pause and cue the opening line before speech begins. */
export function activeWord(words: Pick<Word, 's'>[], at: number) {
  let lo = 0
  let hi = words.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (words[mid].s <= at) lo = mid + 1
    else hi = mid
  }
  return words.length ? Math.max(0, lo - 1) : -1
}
