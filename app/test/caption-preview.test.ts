import { describe, expect, it } from 'vitest'
import type { Word } from '../src/shared/api'
import { captionClock, captionCues, cueAt, defaultHighlight, fitCaption, isYellow, lookFromStyle, rawFrame, spokenAt } from '../src/renderer/src/components/captionPreview'

function speech(...words: string[]): Word[] {
  return words.map((w, i) => ({ id: 'w' + i, source: 'take', w, s: i * .5, e: i * .5 + .25 }))
}

function sample(...args: Parameters<typeof captionCues>) {
  return captionCues(...args)[0]
}

describe('Caption effects', () => {
  it('keeps effects off unless explicitly enabled with valid values', () => {
    expect(lookFromStyle()).toMatchObject({ highlightColor: null, pop: false })
    expect(lookFromStyle({ highlightColor: null, pop: false })).toMatchObject({ highlightColor: null, pop: false })
    expect(lookFromStyle({ highlightColor: 'yellow', pop: 'false' })).toMatchObject({ highlightColor: null, pop: false })
    expect(lookFromStyle({ highlightColor: '#1adB08', pop: true })).toMatchObject({ highlightColor: '#1ADB08', pop: true })
  })

  it('recognizes note and swatch yellow and defaults to a visible second color', () => {
    for (const yellow of ['#ffd54a', '#FFD60A']) {
      expect(isYellow(yellow)).toBe(true)
      expect(defaultHighlight(yellow)).toBe('#66EFC3')
    }
    expect(isYellow('#00CCAA')).toBe(false)
    expect(defaultHighlight('#FFFFFF')).toBe('#FFD54A')
  })

  it('uses half-open source intervals, clears holds and picks the last start on a tie', () => {
    const words = speech('go', 'go', 'go', 'go')
    Object.assign(words[2], { s: .5, e: .625, id: words[1].id })
    expect(spokenAt(words, -.01)).toBe(-1)
    expect(spokenAt(words, 0)).toBe(0)
    expect(spokenAt(words, .25)).toBe(-1)
    expect(spokenAt(words, .5)).toBe(2)
    expect(spokenAt(words, .625)).toBe(-1)
    expect(spokenAt(words, 1.5)).toBe(3)
    expect(spokenAt(words, 1.75)).toBe(-1)
  })

  it('uses the output order and timing for animation while seeking the source for the image', () => {
    const raw = speech('Later', 'first', 'first', 'again.')
    const output = [{ ...raw[2], s: 4, e: 4.25 }, { ...raw[2], s: 4.25, e: 4.5 }, { ...raw[0], s: 4.75, e: 5 }]
    const clock = captionClock(raw, output, undefined, 4.125)
    const sample = cueAt(clock, captionCues(clock.words, 3, 'upper', []), clock.playhead)
    expect(sample.at).toBe(1.125)
    expect(sample.text).toBe('FIRST FIRST LATER')
    expect(sample.words.map((w) => w.s)).toEqual([0, .25, .75])
    expect(spokenAt(sample.words, .25)).toBe(1)
    expect(spokenAt(sample.words, .5)).toBe(-1)
    expect(raw[2].w).toBe('first')
  })

  it('maps a playhead inside a cue to the right take and never substitutes a missing second take', () => {
    const raw = speech('soaked', 'through', 'both', 'our', 'jackets.', 'Then')
    Object.assign(raw[4], { s: 12, e: 12.34, source: 'rain' })
    const edited = speech('soaked', 'through', 'both', 'our', 'jackets.', 'Then')
    Object.assign(edited[4], { source: 'rain' })
    const clock = captionClock(raw, edited, undefined, 2.11)
    const cues = captionCues(clock.words, 3, 'upper', [])
    const current = cueAt(clock, cues, clock.playhead)
    expect(current).toMatchObject({ text: 'OUR JACKETS', focus: 1, index: 1, source: 'rain' })
    expect(current.at).toBeCloseTo(12.11)
    expect(cueAt(clock, cues, cues[0].s).text).toBe('SOAKED THROUGH BOTH')
    expect(cueAt(clock, cues, cues[2].s).text).toBe('THEN')
    expect(rawFrame('rain', 'take', 'url1', { rain: 'url2' })).toBe('url2')
    expect(rawFrame('rain', 'take', 'url1', undefined)).toBeNull()
    expect(rawFrame('take', 'take', 'url1', undefined)).toBe('url1')
    expect(rawFrame('constructor', 'take', 'url1', {})).toBeNull()
  })

  it('uses the next kept word if the selected word is cut, retaining the original file clock', () => {
    const raw = speech('first', 'omit', 'last.')
    const clock = captionClock(raw, raw, ['w0', 'w2'], .5)
    const cue = cueAt(clock, captionCues(clock.words, 3, 'upper', []), clock.playhead)
    expect(clock.timed).toBe(false)
    expect(cue).toMatchObject({ text: 'FIRST LAST', focus: 1, at: 1 })
  })

  it('preserves gaps in phrase fixes and divides time for a different replacement length', () => {
    const words = speech('type', 'script.', 'Here')
    const even = sample(words, 3, 'as-is', [{ from: 'type script', to: 'Java language' }])
    expect(even.text).toBe('Java language')
    expect(spokenAt(even.words, .375)).toBe(-1)
    const merged = sample(words, 3, 'as-is', [{ from: 'type script', to: 'TypeScript' }])
    expect(merged.words).toEqual([{ w: 'TypeScript', s: 0, e: .75 }])
    const split = sample(speech('Hello.'), 3, 'lower', [{ from: 'hello', to: 'Good Morning' }])
    expect(split.text).toBe('good morning')
    expect(spokenAt(split.words, .125)).toBe(1)
  })

  it('preserves attached punctuation, merged numbers and percentage timing', () => {
    const words = speech('“Hey,', 'twenty', 'five', 'percent!', 'then')
    const number = sample(words, 2, 'title', [])
    expect(number.words).toEqual([{ w: '“Hey,', s: 0, e: .25 }, { w: '25%', s: .5, e: 1.75 }])
    expect(sample(words, 3, 'as-is', [], false).text).toBe('“Hey, twenty five')
    const units = sample(speech('3', ',000', 'steps.'), 1, 'upper', [])
    expect(units.text).toBe('3,000 STEPS')
    expect(units.words[0].e).toBe(.75)
  })

  it('breaks on long pauses and sentence ends and offers a short silent-project sample', () => {
    const words = speech('Go', 'now')
    words[1].s = 1.1
    expect(sample(words, 3, 'as-is', []).text).toBe('Go')
    expect(sample(speech('("Fine!")', 'Then'), 3, 'upper', []).text).toBe('FINE')
    expect(sample([], 2, 'upper', []).text).toBe('YOUR WORDS')
  })

  it('fits most cues to one line and balances wide cues across two centered lines', () => {
    const measure = (line: string) => line.length * 80
    expect(fitCaption('FIRST', 105, 8, measure)).toEqual({ size: 105, split: -1 })
    expect(fitCaption('TOO LONG FOR ONE', 105, 8, measure)).toEqual({ size: 76, split: -1 })
    // Both middle splits are 16 characters at the widest. The renderer chooses the first.
    expect(fitCaption('THIS WAS CLEARLY TOO LONG', 105, 8, measure).split).toBe(2)
    expect(fitCaption('ONE TWO THREE FOUR FIVE SIX', 105, 8, measure).split).toBe(3)
    expect(fitCaption('ANUNINTERRUPTEDLONGWORD', 105, 8, measure).split).toBe(-1)
  })
})
