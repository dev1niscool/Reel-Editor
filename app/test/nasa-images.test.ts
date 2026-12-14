import { expect, it, vi } from 'vitest'
import { nasaImages, nasaTopic } from '../src/main/nasa-images'

const signal = new AbortController().signal
const base = 'https://images-assets.nasa.gov/image/'
const asset = (id: string, variant: string) => base + id + '/' + id + '~' + variant + '.jpg'
function image(id = 'PIA12235', title = 'Nearside of the Moon') {
  return {
    href: 'https://untrusted.invalid/collection.json',
    data: [{
      nasa_id: id, title, media_type: 'image', description: 'Moon as seen by a spacecraft',
      center: 'JPL', secondary_creator: 'ISRO/NASA/JPL-Caltech/Brown Univ.'
    }],
    links: [
      { href: asset(id, 'thumb'), rel: 'preview', render: 'image', width: 640, height: 448, size: 33000 },
      { href: asset(id, 'medium'), rel: 'alternate', render: 'image', width: 1280, height: 896, size: 114000 },
      { href: asset(id, 'orig'), rel: 'canonical', render: 'image', width: 2000, height: 1400, size: 249000 }
    ]
  }
}
const response = (...items: unknown[]) => ({ collection: { href: 'http://ignored.invalid/', items } })
const search = (...items: unknown[]) => nasaImages('moon', signal, async () => response(...items))

it('routes only clear astronomy topics to automatic NASA search', () => {
  for (const word of ['Moon', 'mars surface', 'solar eclipse', 'milky way', 'black hole', 'moon landing',
    'galaxy', 'astronaut', 'nebula', 'space station', 'rocket launch', 'saturn rings', 'earth from space', 'spacewalk']) {
    expect(nasaTopic(word), word).toBe(true)
  }
  for (const word of ['coffee', 'office space', 'space heater', 'movie star', 'star wars', 'pizza planet',
    'jane moon', 'planet account', 'contact nasa', 'moon@example.com', 'https://nasa.gov', 'curiosity', 'perseverance', '']) {
    expect(nasaTopic(word), word).toBe(false)
  }
})

it('sends a single encoded query, deduplicates IDs and keeps the full credit with NASA terms', async () => {
  const read = vi.fn(async () => response(image(), image()))
  const results = await nasaImages('moon', signal, read)
  expect(read).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledWith('https://images-api.nasa.gov/search?q=moon&media_type=image&page_size=32', signal)
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({
    credit: {
      provider: 'NASA', license: 'NASA Media Usage Guidelines',
      licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      author: 'ISRO/NASA/JPL-Caltech/Brown Univ.', title: 'Nearside of the Moon',
      source: 'https://images.nasa.gov/details/PIA12235'
    },
    mime: 'image/jpeg', preview: asset('PIA12235', 'thumb'), download: asset('PIA12235', 'orig')
  })
  expect(results[0].score).toBeGreaterThan(0)
  await nasaImages('M31 & Mars#stars', signal, read)
  expect(read).toHaveBeenLastCalledWith('https://images-api.nasa.gov/search?q=M31+%26+Mars%23stars&media_type=image&page_size=32', signal)
})

it('prefers the large JPEG derivative, then bounded alternatives, with a separate small preview', async () => {
  const item = image()
  item.links.push({ ...item.links[1], href: asset('PIA12235', 'large'), width: 1920, height: 1344 })
  expect((await search(item))[0].download).toBe(asset('PIA12235', 'large'))
  item.links[3].size = 14 * 1024 * 1024
  item.links[2].width = 2400
  expect((await search(item))[0].download).toBe(asset('PIA12235', 'medium'))
  item.links[1].height = 4000
  expect(await search(item)).toEqual([])
  item.links[1].height = 896
  item.links[0].size = 513 * 1024
  expect(await search(item)).toEqual([])
})

it('ignores malformed entries and never follows returned links outside the exact item', async () => {
  for (const id of ['../x', 'X/Y', 'KSC?auth', 'abc%23', 'abc#foo', 'x'.repeat(121), 'id\u200b']) {
    expect(await search(image(id))).toEqual([])
  }
  const valid = asset('PIA12235', 'thumb')
  for (const href of [valid.replace('https:', 'http:'), valid.replace('.gov/', '.gov@evil.invalid/'),
    valid.replace('.gov/', '.gov.evil.invalid/'), valid.replace('PIA12235', 'PIA12234'),
    valid + '?track=true', valid + '#x', valid.replace('.jpg', '.png'), valid.replace('/image/', '/abc/../image/')]) {
    const bad = image()
    bad.links[0].href = href
    expect(await search(bad)).toEqual([])
  }
  expect(await search(null, 1, { links: [], data: {} }, { ...image(), links: [null] }, image())).toHaveLength(1)
})

it('excludes copyright flags, protected identifiers, missing attribution and unrelated media types', async () => {
  const row = image()
  for (const patch of [
    { media_type: 'video' }, { secondary_creator: 'Third Party' }, { secondary_creator: '' },
    { description: 'Reproduced with permission. All rights reserved.' }, { description: '© NASA/Example' },
    { description_508: 'Copyright holder' }, { copyright: 'third party' }, { title: 'NASA Logo' },
    { rights: 'restricted' }, { description: 'NSFW image' }, { keywords: ['copyrighted'] },
    { title: 'NASA Insignia' }, { title: 'NASA logotype' }
  ]) expect(await search({ ...row, data: [{ ...row.data[0], ...patch }] })).toEqual([])
})

it('keeps manual-only photos out of automatic search and strips markup from labels', async () => {
  const event = image('NHQ201905310045', 'Moon Celebration')
  const other = image('AS11-45_01', '<b>Launch</b>\u202e &amp; recovery')
  Object.assign(other.data[0], { secondary_creator: '', photographer: 'NASA/May Liu', description: 'Recovery team' })
  const found = await search(event, other, image('KSC03', 'Moon mission experiment'), image('KSC04', 'Moon montage'))
  expect(found.map(x => x.score)).toEqual([0, 0, 0, 0])
  expect(found[1].credit).toMatchObject({ author: 'NASA/May Liu', title: 'Launch & recovery' })
  const [manual] = await nasaImages('launch recovery', signal, async () => response(other))
  expect(manual.score).toBe(0)
})

it('targets JPL imagery for Mars and ranks a direct high-quality result above an event', async () => {
  const data = response(image('X1', 'Mars celebration'), image('X2', 'Mars in Color'))
  const read = vi.fn(async () => data)
  const results = await nasaImages('mars', signal, read)
  expect(read).toHaveBeenCalledWith('https://images-api.nasa.gov/search?q=mars&media_type=image&page_size=32&center=JPL', signal)
  expect(results.map(x => x.credit.title)).toEqual(['Mars in Color', 'Mars celebration'])
  expect(results[0].score).toBeGreaterThan(0)
  expect(results[1].score).toBe(0)
})

it('accepts an explicit NASA credit at the end of an archival caption without guessing an author', async () => {
  const photo = image('s61-03510', 'Suit - astronaut')
  photo.data[0].secondary_creator = ''
  photo.data[0].description = 'Astronaut in a pressure suit. Photo credit: NASA'
  const [item] = await nasaImages('astronaut', signal, async () => response(photo))
  expect(item.credit.author).toBe('NASA')
  expect(item.score).toBeGreaterThan(0)
  photo.data[0].description += ' / Third party'
  expect(await search(photo)).toEqual([])
})

it('recognizes rocket test launches without promoting astronauts’ memorial photos', async () => {
  const launch = image('HQ123', 'Antares Rocket Test Launch')
  const [item] = await nasaImages('rocket launch', signal, async () => response(launch))
  expect(item.score).toBeGreaterThan(0)
  const [event] = await search(image('HQ456', 'Astronauts memorialized on the Moon'))
  expect(event.score).toBe(0)
})

it('never starts an aborted or invalid search and checks for cancellation after the response', async () => {
  const abort = new AbortController()
  const read = vi.fn(async () => { abort.abort(); return response(image()) })
  for (const query of ['', ' ', 'a'.repeat(101), 'a\nb', 'a\u200bb']) {
    expect(await nasaImages(query, signal, read)).toEqual([])
  }
  await expect(nasaImages('moon', AbortSignal.abort(), read)).rejects.toMatchObject({ name: 'AbortError' })
  expect(read).not.toHaveBeenCalled()
  await expect(nasaImages('moon', abort.signal, read)).rejects.toMatchObject({ name: 'AbortError' })
})
