import { expect, it, vi } from 'vitest'
import { flickrImages } from '../src/main/flickr-images'
import { photoSize, qualitySize, relevance } from '../src/main/auto-stock'
import type { ReadPhotoJson } from '../src/main/photo-source'

const site = 'https://www.flickr.com'
const owner = site + '/photos/creator_1/'
const image = (id: number) => 'https://live.staticflickr.com/65535/' + id + '_e762a9fc31_b.jpg'
const source = (id: number) => owner + id + '/'
const standard = 'licenses/by-nc-sa/4.0'
function item(id = 111, license = standard, title = 'Coffee beans', keywords = 'coffee beans') {
  return `<item>
    <title>${title}</title><link>${source(id)}</link>
    <description>&lt;a href=&quot;https://unrelated.invalid/&quot;&gt;Photo&lt;/a&gt;</description>
    <media:content url="${image(id)}"
      type="image/jpeg" height="683" width="1024"/>
    <media:credit role="photographer">Studio</media:credit>
    <media:category scheme="urn:flickr:tags">${keywords}</media:category>
    <creativeCommons:license>https://creativecommons.org/${license}/deed.en</creativeCommons:license>
  </item>`
}
function embed(id = 111) {
  return {
    type: 'photo', flickr_type: 'photo', web_page: source(id), url: image(id), width: 1024, height: 683,
    author_name: 'Studio', author_url: owner, title: 'Coffee beans', license: 'CC BY-NC-SA 4.0', license_id: '15',
    html: '<script src="https://unrelated.invalid/"></script>'
  }
}
const signal = () => new AbortController().signal
function feed(items: string, read = (id: number): unknown => embed(id)) {
  return vi.fn<ReadPhotoJson>(async (raw, _signal, format) => {
    if (format === 'rss') return '<rss><channel>' + items + '</channel></rss>'
    const link = new URL(raw).searchParams.get('url')
    return read(Number(link?.split('/').at(-2)))
  })
}

it('uses only the public tag feed and official oEmbed and derives a small static preview', async () => {
  const read = feed(item())
  const abort = signal()
  const found = await flickrImages('  Coffee   beans ', abort, read)
  expect(read.mock.calls).toEqual([
    [site + '/services/feeds/photos_public.gne?format=rss_200&tags=coffee%2Cbeans&tagmode=all', abort, 'rss'],
    [site + '/services/oembed/?format=json&url=' + encodeURIComponent(source(111)), abort]
  ])
  expect(found).toEqual([{
    credit: {
      provider: 'Flickr', title: 'Coffee beans', author: 'Studio', source: source(111), license: 'CC BY-NC-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/'
    },
    mime: 'image/jpeg', preview: image(111).replace('_b.jpg', '_m.jpg'), download: image(111), score: expect.any(Number)
  }])
  expect(found[0].score).toBeGreaterThan(0)
})

it.each([
  ['licenses/by/4.0', '11', 'CC BY 4.0'],
  ['licenses/by-sa/4.0', '12', 'CC BY-SA 4.0'],
  ['licenses/by-nc/4.0', '14', 'CC BY-NC 4.0'],
  ['licenses/by-nc-sa/4.0', '15', 'CC BY-NC-SA 4.0'],
  ['licenses/by/2.0', '4', 'CC BY 2.0'],
  ['licenses/by-nc/2.0', '2', 'CC BY-NC 2.0'],
  ['publicdomain/zero/1.0', '9', 'CC0'],
  ['publicdomain/mark/1.0', '10', 'Public Domain']
])('matches the RSS grant for %s to Flickr’s license ID and label', async (path, license_id, license) => {
  const read = feed(item(111, path), () => ({ ...embed(), license_id, license }))
  const [choice] = await flickrImages('coffee', signal(), read)
  expect(choice.credit).toMatchObject({ license, licenseUrl: 'https://creativecommons.org/' + path + '/' })
})

it('never requests metadata for ND, missing licenses, unsafe labels, unrelated or mismatched media', async () => {
  const invalid = [
    item(1, 'licenses/by-nd/4.0'), item(2, 'licenses/by-nc-nd/4.0'),
    item().replace(/<creativeCommons:license>.*<\/creativeCommons:license>/, ''),
    item().replace('creativecommons.org/', 'creativecommons.org.example.com/'),
    item().replace('www.flickr.com/', 'www.flickr.com@another.invalid/'),
    item().replace('live.staticflickr.com/', 'staticflickr.com.invalid/'),
    item().replace(image(111), image(222)), item().replace('_b.jpg', '_b.jpg?redirect=unexpected'),
    item().replace('_b.jpg', '_b.png'), item().replace('image/jpeg', 'image/svg+xml'),
    item(7, standard, 'NSFW coffee'), item(8, standard, 'Coffeemaker', 'tea'),
    item().replace('</item>', '<creativeCommons:license>another license</creativeCommons:license></item>')
  ]
  const read = feed(invalid.join(''))
  expect(await flickrImages('coffee', signal(), read)).toEqual([])
  expect(read).toHaveBeenCalledTimes(1)
})

it('skips incorrect oEmbed rights, missing credits, unexpected formats or changed photo identity', async () => {
  for (const patch of [
    { license_id: '0' }, { license: 'All Rights Reserved' }, { license: 'CC BY 4.0' },
    { type: 'video' }, { web_page: source(222) }, { url: image(222) }, { width: 9000 }, { height: 0 },
    { author_name: '' }, { author_url: 'https://other.invalid/' }, { title: '<b>Injected</b>' }, { title: 'file:///private' }
  ]) {
    expect(await flickrImages('coffee', signal(), feed(item(), () => ({ ...embed(), ...patch })))).toEqual([])
  }
})

it('limits each feed to 20 recent posts and verifies at most two distinct, relevant, licensed photos', async () => {
  const read = feed(item(1) + item(1) + item(2) + item(3), id => {
    if (id === 1) throw Error('a photo became unavailable')
    return embed(id)
  })
  const found = await flickrImages('coffee', signal(), read)
  expect(found.map(choice => choice.credit.source)).toEqual([source(2)])
  expect(read).toHaveBeenCalledTimes(3)
  const long = feed(item(1, 'licenses/by-nd/4.0').repeat(20) + item(2))
  expect(await flickrImages('coffee', signal(), long)).toEqual([])
  expect(long).toHaveBeenCalledTimes(1)
})

it('leaves small or incidental results for manual review and keeps strict Commons size limits', async () => {
  expect(photoSize(1024, 576)).toBe(true)
  expect(photoSize(576, 1024)).toBe(true)
  expect(photoSize(1024, 575)).toBe(false)
  expect(photoSize(1400, 576)).toBe(false)
  expect(photoSize(960, 720)).toBe(true)
  expect(qualitySize(1024, 683)).toBe(false)
  expect(relevance('coffee', 'Coffee beans', { width: 1024, height: 683, size: 1234 })).toBe(0)
  const read = feed(item(1) + item(2, standard, 'Lunch', 'meal '.repeat(40) + 'coffee'), id =>
    id === 1 ? { ...embed(id), width: 640, height: 480 } : { ...embed(id), title: 'Lunch' })
  expect((await flickrImages('coffee', signal(), read)).map(c => c.score)).toEqual([0, 0])
})

it('does not parse entity declarations, expand embedded links or process unbounded documents', async () => {
  for (const input of ['<!DOCTYPE rss [<!ENTITY sample "none">]>' + item(), '<![CDATA[' + item() + ']]>', item() + 'x'.repeat(524288)]) {
    const read = feed(input)
    expect(await flickrImages('coffee', signal(), read)).toEqual([])
    expect(read).toHaveBeenCalledTimes(1)
  }
})

it('never starts on blank or pre-cancelled queries and stops before the next oEmbed if cancelled', async () => {
  const abort = new AbortController()
  const read = feed(item(1) + item(2), id => { abort.abort(); return embed(id) })
  expect(await flickrImages('  ', signal(), read)).toEqual([])
  await expect(flickrImages('coffee', AbortSignal.abort(), read)).rejects.toMatchObject({ name: 'AbortError' })
  expect(read).not.toHaveBeenCalled()
  await expect(flickrImages('coffee', abort.signal, read)).rejects.toMatchObject({ name: 'AbortError' })
  expect(read).toHaveBeenCalledTimes(2)
})
