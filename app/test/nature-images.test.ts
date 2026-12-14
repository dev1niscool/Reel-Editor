import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { natureImages, natureTopic } from '../src/main/nature-images'

// Keep these tests offline and advance the API rate limiter without wall-clock waits.
const clock = vi.hoisted(() => ({ now: 0 }))
vi.mock('node:timers/promises', () => ({ setTimeout: async (ms: number) => { clock.now += ms } }))
beforeEach(() => { vi.spyOn(performance, 'now').mockImplementation(() => clock.now) })
afterEach(() => { vi.restoreAllMocks() })

const signal = new AbortController().signal
const base = 'https://inaturalist-open-data.s3.amazonaws.com/photos/'
const tiger = { id: 41967, name: 'Panthera tigris', preferred_common_name: 'Tiger', matched_term: 'Tiger', is_active: true }
const photo = (id = 214) => ({
  id, url: base + id + '/square.jpg', original_dimensions: { width: 1536, height: 2048 },
  hidden: false, flags: [], moderator_actions: [], license_code: 'cc-by-nc',
  attribution: '(c) Max, Jane, some rights reserved (CC BY-NC)'
})
const observation = (...photos: unknown[]) => ({
  spam: false, flags: [], quality_grade: 'research', taxon: tiger, photos, user: { login: 'observer' }
})
function mockRead(observations: unknown[], taxa: unknown[] = [tiger]) {
  return vi.fn(async (url: string, _signal: AbortSignal) => ({
    results: url.includes('/taxa/') ? taxa : observations
  }))
}
const search = (...photos: unknown[]) => natureImages('tiger', signal, mockRead([observation(...photos)]))

it('routes only clear wildlife and plant subjects to automatic nature search', () => {
  for (const term of ['Birds', 'red fox', 'giant panda', 'hummingbird', 'polar bear', 'monarch butterfly',
    'sea turtle', 'honey bees', 'foxes', 'fish', 'lions', 'dogs', 'flowers', 'orchid', 'oak tree', 'sunflower',
    'butterflies', 'mushrooms', 'plants', 'wildlife']) expect(natureTopic(term), term).toBe(true)
  for (const term of ['john bird', 'secret tiger', 'dog food', 'cat video', 'tiger woods', 'apple', 'python',
    'coffee', 'home garden', 'stock market', 'bird.jpg', 'https://flowers', '🐯', '', 'fox\na']) {
    expect(natureTopic(term), term).toBe(false)
  }
})

it('uses an exact active taxon and two rate-limited, field-limited API requests', async () => {
  const times: number[] = []
  const read = mockRead([observation(photo(), photo())], [
    { ...tiger, id: 1, is_active: false },
    { ...tiger, id: 2, name: 'Esox masquinongy', preferred_common_name: 'Muskellunge' },
    tiger
  ])
  const found = await natureImages('Tiger', signal, (...args) => {
    times.push(clock.now)
    return read(args[0], args[1])
  })
  expect(times).toHaveLength(2)
  expect(times[1] - times[0]).toBeGreaterThanOrEqual(1000)
  const calls = read.mock.calls.map(([url, s]) => {
    expect(s).toBe(signal)
    const endpoint = new URL(url)
    expect(endpoint.origin).toBe('https://api.inaturalist.org')
    expect(endpoint.searchParams.get('fields')).not.toMatch(/location|place|description|comments|email|geojson/)
    return endpoint
  })
  expect(calls.map(u => u.pathname)).toEqual(['/v2/taxa/autocomplete', '/v2/observations'])
  expect(calls[0].searchParams.get('q')?.toLowerCase()).toBe('tiger')
  expect(calls[1].searchParams.get('taxon_id')).toBe('41967')
  expect(calls[1].searchParams.get('photo_license')).toBe('cc0,cc-by,cc-by-nc')
  expect(calls[1].searchParams.get('quality_grade')).toBe('research')
  expect(calls[1].searchParams.has('q')).toBe(false)
  expect(found).toHaveLength(1)
  expect(found[0]).toMatchObject({
    credit: {
      provider: 'iNaturalist', title: 'Tiger (Panthera tigris)', author: 'Max, Jane',
      source: 'https://www.inaturalist.org/photos/214', license: 'CC BY-NC 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/'
    },
    preview: base + '214/medium.jpg', download: base + '214/original.jpg', mime: 'image/jpeg'
  })
  expect(found[0].score).toBeGreaterThan(0)
})

it('allows only each photo’s own verified license and credit, regardless of the observation license', async () => {
  const by = { ...photo(301), license_code: 'cc-by', attribution: '(c) Jane, some rights reserved (CC BY)' }
  const cc0 = { ...photo(302), license_code: 'cc0', attribution: 'no rights reserved' }
  const found = await natureImages('tiger', signal, mockRead([{
    ...observation(by, cc0, photo()), license_code: 'cc-by-sa'
  }]))
  expect(found.map(p => p.credit)).toEqual(expect.arrayContaining([
    expect.objectContaining({ author: 'Jane', license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' }),
    expect.objectContaining({ author: 'observer', license: 'CC0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' })
  ]))
  expect(found).toHaveLength(3)
  for (const license_code of [undefined, null, 'all-rights-reserved', '', 'cc-by-sa', 'cc-by-nc-sa', 'cc-by-nd', 'cc-by-nc-nd', 'cc-by', 'cc0', '__proto__']) {
    expect(await search({ ...photo(), license_code })).toEqual([])
  }
  for (const attribution of [undefined, '', '© Public domain', '(c) , some rights reserved (CC BY)', '<script/>']) {
    expect(await search({ ...by, attribution })).toEqual([])
  }
})

it('keeps descendants of the resolved taxon and rejects unrelated taxa, spam and flagged results', async () => {
  const bird = { ...tiger, id: 3, name: 'Aves', preferred_common_name: 'Birds', matched_term: 'Bird' }
  const eagle = { id: 5305, ancestor_ids: [1, 3, 5305], preferred_common_name: 'Bald Eagle', name: 'Haliaeetus leucocephalus' }
  const row = { ...observation(photo()), taxon: eagle }
  const found = await natureImages('bird', signal, mockRead([
    null, { photos: [] }, observation(photo(200)), { ...row, spam: true }, { ...row, quality_grade: 'casual' },
    { ...row, flags: [{}] }, { ...row, taxon: { ...eagle, ancestor_ids: [13] } }, row
  ], [bird]))
  expect(found).toHaveLength(1)
  expect(found[0].credit.title).toContain('Bald Eagle')
  expect(found[0].score).toBeGreaterThan(0)
  const filtered = await natureImages('bird', signal, mockRead([
    { ...row, spam: true }, { ...row, quality_grade: 'casual' }, { ...row, flags: [{}] },
    { ...row, taxon: { ...eagle, ancestor_ids: [13] } }
  ], [bird]))
  expect(filtered).toEqual([])
})

it('never follows hostile, malformed or cross-photo URLs, hidden media or moderation flags', async () => {
  const original = photo()
  const valid = original.url
  for (const url of [valid.replace('https:', 'http:'), valid.replace('.com/', '.com@evil.invalid/'),
    valid.replace('.com/', '.com.invalid/'), valid.replace('214', '215'), valid.replace('square', 'original'),
    valid.replace('photos/', '../photos/'), valid + '#x', valid + '?x=1', valid.replace('.jpg', '.svg')]) {
    expect(await search({ ...original, url })).toEqual([])
  }
  for (const patch of [{ id: '../214' }, { id: -2 }, { id: 0 }, { id: 1.5 }, { id: Number.MAX_SAFE_INTEGER + 1 },
    { hidden: true }, { flags: [{}] }, { moderator_actions: [{}] }, { original_dimensions: null },
    { original_dimensions: { width: 100, height: 100 } }, { original_dimensions: { width: '960', height: 1280 } }]) {
    expect(await search({ ...original, ...patch })).toEqual([])
  }
  expect(await search(null, [], 1, {}, original)).toHaveLength(1)
})

it('uses a 1024px derivative for oversized originals, scores actual download dimensions and limits result count', async () => {
  const [large] = await search({ ...photo(), original_dimensions: { width: 4000, height: 3000 } })
  expect(large.download).toBe(base + '214/large.jpg')
  expect(large.score).toBeGreaterThan(0)
  const [smallCard] = await search({ ...photo(), original_dimensions: { width: 4096, height: 2304 } })
  expect(smallCard.score).toBeGreaterThan(0) // 1024 × 576
  const [manual] = await search({ ...photo(), original_dimensions: { width: 4096, height: 2300 } }) // 1024 × 575
  expect(manual.score).toBe(0)
  const [scientific] = await natureImages('Panthera tigris', signal, mockRead([observation(photo())]))
  expect(scientific.score).toBe(0)
  expect(await natureImages('tiger', signal, mockRead(Array.from({ length: 30 }, (_, i) => observation(photo(i + 1)))))).toHaveLength(10)
})

it('rejects invalid queries, encodes manual text and never searches observations for unrelated autocomplete results', async () => {
  const read = mockRead([observation(photo())], [null, { ...tiger, id: '41967' }, { ...tiger, is_active: false }])
  for (const query of ['', ' ', 'a'.repeat(101), 'fox\ncat', 'a\u200bb']) expect(await natureImages(query, signal, read)).toEqual([])
  await expect(natureImages('tiger', AbortSignal.abort(), read)).rejects.toMatchObject({ name: 'AbortError' })
  expect(read).not.toHaveBeenCalled()
  expect(await natureImages('a & b#c', signal, read)).toEqual([])
  expect(read).toHaveBeenCalledOnce()
  expect(new URL(read.mock.calls[0][0]).searchParams.get('q')).toBe('a & b#c')
  const partial = mockRead([observation(photo())], [{ ...tiger, name: 'Arctiinae', preferred_common_name: 'Tiger Moths', matched_term: 'Tiger Moths' }])
  expect(await natureImages('tiger', signal, partial)).toEqual([])
  expect(partial).toHaveBeenCalledOnce()
})

it('stops on cancellation after either response and propagates provider failures without retries', async () => {
  for (const stop of [1, 2]) {
    const abort = new AbortController()
    let calls = 0
    await expect(natureImages('tiger', abort.signal, async () => {
      if (++calls === stop) abort.abort()
      return { results: calls === 1 ? [tiger] : [observation(photo())] }
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls).toBe(stop)
  }
  const read = vi.fn(async () => { throw new Error('rate limited') })
  await expect(natureImages('tiger', signal, read)).rejects.toThrow('rate limited')
  expect(read).toHaveBeenCalledOnce()
})

it('excludes dead specimens and animal traces, and uses exact plural group names for butterfly ranking', async () => {
  const butterfly = { ...tiger, name: 'Papilionoidea', preferred_common_name: 'Butterflies', matched_term: 'Butterfly' }
  const row = { ...observation(photo()), taxon: { id: 15, name: 'Danaus plexippus', ancestor_ids: [41967] } }
  const annotated = (id: number, attribute: number, value: number) => ({
    ...row, photos: [photo(id)], annotations: [{ controlled_attribute_id: attribute, controlled_value_id: value }]
  })
  const read = mockRead([annotated(1, 17, 19), annotated(2, 22, 25), annotated(3, 17, 18)], [butterfly])
  const results = await natureImages('butterflies', signal, read)
  expect(results).toHaveLength(1)
  expect(results[0].credit.source).toBe('https://www.inaturalist.org/photos/3')
  expect(results[0].score).toBeGreaterThan(0)
})

it('searches for observed blooms when asked for flowers', async () => {
  const plants = { ...tiger, name: 'Angiospermae', preferred_common_name: 'Flowering plants', matched_term: 'Flower' }
  const row = { ...observation(photo()), taxon: { id: 16, name: 'Rosa rubiginosa', ancestor_ids: [41967] } }
  const read = mockRead([{ ...row, annotations: [{ controlled_attribute_id: 12, controlled_value_id: 13 }] }], [plants])
  const [result] = await natureImages('flowers', signal, read)
  expect(result.score).toBeGreaterThan(0)
  const url = new URL(read.mock.calls[1][0])
  expect(url.searchParams.get('term_id')).toBe('12')
  expect(url.searchParams.get('term_value_id')).toBe('13')
})
