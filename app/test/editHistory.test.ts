import { describe, expect, it } from 'vitest'
import { activeWord, groupWords } from '../src/renderer/src/components/wordTiming'
import { editHistory, startHistory } from '../src/renderer/src/screens/editHistory'
import type { Word } from '../src/shared/api'

describe('Adjustment history', () => {
  it('restores cuts and settings across tabs without mutating earlier versions', () => {
    const initial = startHistory(['a', 'b', 'c'])
    const cut = editHistory(initial, { type: 'cut', kept: new Set(['a', 'c']) })
    const captions = editHistory(cut, { type: 'set', key: 'captions', value: { enabled: false } })
    const revertCaptions = editHistory(captions, { type: 'undo' })
    const revertCut = editHistory(revertCaptions, { type: 'undo' })

    expect(initial.current.patch).toEqual({})
    expect([...initial.current.kept]).toEqual(['a', 'b', 'c'])
    expect(revertCaptions.current).toEqual(cut.current)
    expect(revertCut.current).toEqual(initial.current)
    expect(editHistory(revertCut, { type: 'undo' })).toBe(revertCut)

    const redoCut = editHistory(revertCut, { type: 'redo' })
    expect(redoCut.current).toEqual(cut.current)
    expect(editHistory(redoCut, { type: 'redo' }).current).toEqual(captions.current)
    const branch = editHistory(redoCut, { type: 'set', key: 'post', value: { caption: 'Hi' } })
    expect(editHistory(branch, { type: 'redo' })).toBe(branch)
  })

  it('merges successive edits to one field and keeps a separate step for the next field', () => {
    let state = startHistory(['a'])
    for (const text of ['H', 'Hi', 'Hi!']) {
      state = editHistory(state, { type: 'set', key: 'cover', value: { text }, field: 'cover-copy' })
    }
    state = editHistory(state, { type: 'set', key: 'cover', value: { text: 'Hi!', atSourceTime: 2 }, field: 'cover-time' })
    expect(state.past).toHaveLength(2)
    expect(editHistory(state, { type: 'undo' }).current.patch.cover).toEqual({ text: 'Hi!' })
    expect(editHistory(editHistory(state, { type: 'undo' }), { type: 'undo' }).current.patch).toEqual({})
  })

  it('applies a late music start to the new selection without moving a manual marker', () => {
    const selection = { enabled: true, track: 'Library/Music/Song.mp3', startAt: 0 }
    const selected = editHistory(startHistory(['a']), { type: 'set', key: 'music', value: selection })
    const anotherTab = editHistory(selected, { type: 'set', key: 'post', value: { caption: 'A' } })
    const automatic = editHistory(anotherTab, { type: 'intro', selection, seconds: 3.5 })
    expect(automatic.current.patch.music?.startAt).toBe(3.5)
    expect(editHistory(automatic, { type: 'undo' }).current.patch.music?.startAt).toBe(3.5)
    expect(automatic.past).toHaveLength(2)
    const manual = editHistory(selected, { type: 'set', key: 'music', value: { ...selection, startAt: 1 } })
    expect(editHistory(manual, { type: 'intro', selection, seconds: 3.5 }).current.patch.music?.startAt).toBe(1)
    const cleared = editHistory(selected, { type: 'undo' })
    expect(editHistory(cleared, { type: 'intro', selection, seconds: 3.5 }).current.patch.music).toBeUndefined()
  })

  it('bounds undo memory and clears both stacks after a save', () => {
    let state = startHistory(['a'])
    for (let n = 0; n < 125; n++) {
      state = editHistory(state, { type: 'set', key: 'post', value: { caption: String(n) } })
    }
    expect(state.past).toHaveLength(100)
    expect(state.past[0].patch.post?.caption).toBe('24')
    const saved = editHistory(editHistory(state, { type: 'undo' }), { type: 'saved' })
    expect(saved).toEqual(startHistory(['a']))
  })
})

describe('Transcript navigation on the rendered timeline', () => {
  const words: Word[] = [
    { id: 'a', w: 'We', s: .1, e: .3, source: 'take1' },
    { id: 'b', w: 'left.”', s: .4, e: .8, source: 'take1' },
    { id: 'a', w: 'We', s: .9, e: 1.1, source: 'take1' },
    { id: 'c', w: 'saw', s: 2.1, e: 2.2, source: 'take1' },
    { id: 'd', w: 'you', s: 2.3, e: 2.4, source: 'take2' }
  ]
  it('breaks at punctuation, pauses and source changes without losing a repeated word', () => {
    const groups = groupWords(words)
    expect(groups.map((g) => g.start)).toEqual([0, 2, 3, 4])
    expect(groups.flatMap((g) => g.words)).toEqual(words)
    expect(groupWords(words, 1)).toHaveLength(words.length)
  })
  it('uses the visible occurrence at a boundary and keeps it during a pause', () => {
    expect(activeWord([], 0)).toBe(-1)
    expect(activeWord(words, 0)).toBe(0)
    expect(activeWord(words, .4)).toBe(1)
    expect(activeWord(words, .9)).toBe(2)
    expect(activeWord(words, 2)).toBe(2)
    expect(activeWord(words, 3)).toBe(4)
  })
})
