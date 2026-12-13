import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { LibraryBin, ProjectJson, Word } from '../src/shared/api'
import { visualAssets, visualPicks } from '../src/shared/visual-picks'

function bin(key: LibraryBin['key'], ...names: string[]): LibraryBin {
  return { key, dir: key, label: key, files: names.map(name => ({
    name, path: '/Library/' + key + '/' + name, size: 1, modifiedAt: '', url: 'reel-media://f/' + name
  })) }
}
function spoken(...words: string[]): Word[] {
  return words.map((w, i) => ({ id: 'w' + i, source: 's1', s: i * 0.3, e: i * 0.3 + 0.25, w }))
}
const span = (from: string, to = from) => ({ from, to })
const keep = (words: Word[]) => ({ keep: [span(words[0].id, words.at(-1)!.id)] })
const images = (...names: string[]) => visualAssets([bin('images', ...names)])
const demo: Word[] = JSON.parse(readFileSync(resolve('../site/assets/demo-words.json'), 'utf8')).words
const rendered: Word[] = JSON.parse(readFileSync(resolve('resources/demo-edit/timeline.json'), 'utf8')).words
const project: ProjectJson = JSON.parse(readFileSync(resolve('resources/demo-edit/project.json'), 'utf8'))

it('uses only local pictures and footage, excluding other bins, misfiled audio and invalid names', () => {
  const assets = visualAssets([
    bin('exports', 'Coast.mp4'), bin('raw', 'Coast.mp4'), bin('music', 'Coast.mp3'),
    bin('images', 'Coast.png', 'Coast.mp3', 'Coast.svg', '.Coast.jpg', '../Coast.webp', 'X:\\Coast.jpg', 'https://host/Coast.jpg'),
    bin('broll', 'Coast.MOV', 'Coast.jpeg', 'Coast.txt')
  ])
  expect(assets.map(a => [a.path, a.video])).toEqual([['Library/Images/Coast.png', false], ['Library/B-roll/Coast.MOV', true]])
})

it('matches the bundled travel transcript in playback order and leaves the project unchanged', () => {
  const assets = visualAssets([bin('images', 'Commons Coast - 1a2b3c4d.jpg', 'Rain on glass.webp'), bin('broll', 'Light.mp4')])
  const result = visualPicks(demo, demo, project.cut, rendered, assets, project.broll!)
  expect(result.estimated).toBe(false)
  expect(result.picks.map(p => [p.phrase, p.seconds, p.anchor, p.asset.path])).toEqual([
    ['rain', 2.26, span('w5', 'w10'), 'Library/Images/Rain on glass.webp'],
    ['light', 5.94, span('w14', 'w18'), 'Library/B-roll/Light.mp4'],
    ['coast', 12.66, span('w28', 'w30'), 'Library/Images/Commons Coast - 1a2b3c4d.jpg']
  ])
  expect(project.broll).toEqual([])
  expect(visualPicks(demo, demo, project.cut, rendered, [], []).picks).toEqual([])
})

it('prefers complete exact phrases, including accents and connectors, over isolated words', () => {
  const words = spoken('A', 'Statue', 'of', 'Liberty.')
  const assets = images('Liberty.png', 'The_STATUE-of-liberty-view.jpeg', 'Statue-of-Liberty.png')
  const { picks } = visualPicks(words, words, keep(words), words, assets, [])
  expect(picks).toHaveLength(1)
  expect(picks[0]).toMatchObject({ phrase: 'Statue of Liberty', anchor: span('w1', 'w3'), asset: { file: { name: 'Statue-of-Liberty.png' } } })
  const other = spoken('Café', '東京')
  expect(visualPicks(other, other, keep(other), other, images('CAFE\u0301-東京.jpg'), []).picks[0].phrase).toBe('Café 東京')
})

it('rejects substring guesses, filler, generic camera names, and unrelated media', () => {
  const words = spoken('rain', 'light', 'the', 'this', 'photo', '2020')
  const assets = images('train.jpg', 'lighthouse.png', 'the-this.webp', 'photo_2020.jpg', 'Dog.jpg')
  expect(visualPicks(words, words, keep(words), words, assets, []).picks).toEqual([])
  expect(visualPicks(words, [], keep(words), words, images('rain.jpg'), []).picks).toEqual([])
})

it('ignores removed words, stops at cut edges and estimates the changed output time', () => {
  const words = spoken('Golden', 'red', 'gate', 'bridge')
  const remaining = [words[0], words[2], words[3]]
  const result = visualPicks(words, remaining, keep(words), words, images('Golden-Gate.jpg', 'Red.jpg'), [])
  expect(result.estimated).toBe(true)
  expect(result.picks.map(p => [p.phrase, p.anchor])).toEqual([['Golden', span('w0')]])
  const takes = words.map((w, i) => i ? { ...w, source: 'second' } : w)
  expect(visualPicks(takes, takes, keep(takes), takes, images('Golden-red.png'), []).picks[0].anchor).toEqual(span('w0'))
})

it('uses reordered output times and leaves space between neighbouring ideas', () => {
  const words = spoken('Beach', 'Harbor', 'Forest')
  const order = { keep: [span('w2'), span('w0', 'w1')] }
  const output = [words[2], words[0], words[1]].map((w, i) => ({ ...w, s: i * 2, e: i * 2 + 0.3 }))
  const { picks, estimated } = visualPicks(words, words, order, output, images('Forest.jpg', 'Beach.jpg', 'Harbor.png'), [])
  expect(estimated).toBe(false)
  expect(picks.map(p => [p.seconds, p.anchor])).toEqual([[0, span('w2')], [4, span('w1')]])
})

it('uses only the first rendered occurrence of a repeated anchor', () => {
  const words = spoken('Sea.', 'Clouds.')
  const cut = { keep: [span('w0'), span('w1'), span('w0')] }
  const output = [words[0], words[1], words[0]].map((w, i) => ({ ...w, s: i * 3, e: i * 3 + 0.4 }))
  const existing = { id: 'b1', anchor: span('w0'), treatment: 'full-frame', asset: null }
  const result = visualPicks(words, words, cut, output, images('Sea.png', 'Clouds.png'), [existing])
  expect(result.estimated).toBe(false)
  expect(result.picks.map(p => [p.seconds, p.phrase])).toEqual([[3, 'Clouds']])
})

it('estimates a short splice even when the source video had a long deleted passage', () => {
  const words = spoken('Start', 'passage', 'rain')
  words[1].e = 59
  words[2].s = 59.01
  words[2].e = 59.3
  const result = visualPicks(words, [words[0], words[2]], { ...keep(words), gapCap: 5 }, words, images('Rain.png'), [])
  expect(result.estimated).toBe(true)
  expect(result.picks[0].seconds).toBeLessThan(0.5)
})

it('respects existing word ranges and extended holds even if an anchor endpoint was cut', () => {
  const assets = images('Rain.jpg', 'Light.jpg', 'Coast.jpg')
  const item = { id: 'b1', treatment: 'full-frame', asset: null, anchor: span('w4', 'w7'), params: { hold: 6 } }
  const kept = demo.filter(w => w.id !== 'w4')
  expect(visualPicks(demo, kept, project.cut, rendered, assets, [item]).picks.map(p => p.phrase)).toEqual(['coast'])
  const removed = { ...item, anchor: span('w4') }
  expect(visualPicks(demo, kept, project.cut, rendered, assets, [removed]).picks.map(p => p.phrase)).toContain('rain')
})

it('never reuses a file already placed and offers a repeated subject once', () => {
  const words = spoken('Sea.', 'Sea.').map((w, i) => ({ ...w, s: i * 4, e: i * 4 + 0.4 }))
  const assets = images('Sea.jpg')
  const { picks } = visualPicks(words, words, keep(words), words, assets, [])
  expect(picks.map(p => p.seconds)).toEqual([0])
  const placed = { id: 'b1', anchor: span('w0'), asset: picks[0].asset.path, treatment: 'full-frame' }
  expect(visualPicks(words, words, keep(words), words, assets, [placed]).picks).toEqual([])
})
