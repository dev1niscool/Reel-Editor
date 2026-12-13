export const duration = 14.4
export const clipPosition = seconds => Math.min(duration, Math.max(0, seconds || 0))
export const formatTime = seconds => [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(n => String(n).padStart(2, '0')).join(':')

// Phrase breaks for the 31 timed words in the included sample. Times come from its actual edit.
const breaks = [0, 2, 4, 7, 9, 12, 15, 17, 19, 22, 24, 27, 29, 31]
export function activeLine(words, time) {
  for (let i = 1; i < breaks.length; i++) {
    const phrase = words.slice(breaks[i-1], breaks[i])
    if (!phrase.length || time < phrase[0].s) break
    const end = Math.min(phrase.at(-1).e + 0.16, words[breaks[i]]?.s ?? duration - 0.04)
    if (time < end) {
      const index = Math.max(0, phrase.findLastIndex(word => time >= word.s))
      return { index, words:phrase, text:phrase.map(w => w.w).join(' '), active:phrase[index].w }
    }
  }
  return null
}

export function nextPosition(time, words, cut) {
  if (!cut) return time
  for (let i = 1; i < words.length; i++) {
    const a = words[i-1].e
    const b = words[i].s
    if (b - a >= .5 && time >= a + .12 && time < b - .08) return b - .08
  }
  return time
}
