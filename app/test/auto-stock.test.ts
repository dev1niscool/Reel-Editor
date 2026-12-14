import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nativeImage } from 'electron'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createAutoStock, createStockLibrary } from '../src/main/stock'
import { sanitizeStockVideo } from '../src/main/stock-video'
import { reelEditorRoot, binDir } from '../src/main/paths'
import { setupPaths } from './helpers'

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: vi.fn((data: Buffer) => ({
      isEmpty: () => false, getSize: () => ({ width: data.readUInt16BE(17), height: data.readUInt16BE(15) }), toBitmap: () => Buffer.alloc(4)
    })),
    createFromBitmap: vi.fn(() => ({ toJPEG: () => Buffer.from('clean pixels') }))
  }
}))
vi.mock('../src/main/stock-video', () => ({
  sanitizeStockVideo: vi.fn(async () => Buffer.from('000000186674797069736f6d', 'hex'))
}))

const API = 'https://commons.wikimedia.org/w/api.php'
const HOST = 'https://upload.wikimedia.org/wikipedia/commons/'
const SOURCE = 'https://commons.wikimedia.org/wiki/File:'
const PIXELS = Buffer.from('ffd8ffe1000645584946ffc0000b080438078001011100ffd9', 'hex')
const CLIP = Buffer.from('1a45dfa3010000000000001f4286810142f7810142f2810442f381080000', 'hex')
const signal = () => new AbortController().signal
const credit = () => ({
  LicenseShortName: { value: 'CC0' }, License: { value: 'cc0' },
  AttributionRequired: { value: 'false' }, Artist: { value: '<b>Filmmaker</b>' },
  LicenseUrl: { value: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  ImageDescription: { value: '' }, Restrictions: { value: '' }
})
const still = (file = 'Coffee_beans.jpg') => ({
  ns: 6, title: 'File:' + file.replaceAll('_', ' '), imageinfo: [{
    mime: 'image/jpeg', thumburl: HOST + 'thumb/1/15/' + file + '/330px-' + file + '?utm_source=ignored',
    url: 'https://elsewhere.invalid/original.jpg', width: 2500, height: 1800, size: 900000, extmetadata: credit()
  }]
})
const clip = (file = 'Bright_ocean.webm') => ({
  ns: 6, title: 'File:' + file.replaceAll('_', ' '), videoinfo: [{
    mime: 'video/webm', width: 1920, height: 1080, duration: 12, size: 2000000, extmetadata: credit(),
    url: HOST + '1/15/' + file + '?utm_campaign=ignored'
  }]
})
const results = (...pages: unknown[]) => Response.json({ query: { pages } })
const media = (data = PIXELS, mime = 'image/jpeg') => new Response(new Uint8Array(data), { headers: { 'Content-Type': mime } })
const video = () => media(CLIP, 'video/webm')

function fixture(handle: (url: string) => Response | Promise<Response>) {
  const request = vi.fn<typeof fetch>(async url => handle(String(url)))
  return { request, lookup: createAutoStock(request) }
}

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'reel-auto-commons-'))
  setupPaths(home)
})
afterEach(async () => {
  vi.clearAllMocks()
  await rm(home, { recursive: true, force: true })
})

describe('automatic Commons lookup', () => {
  it('never requests unsuitable, private, structured, lengthy or cancelled input', async () => {
    const { lookup, request } = fixture(() => results())
    for (const query of [
      '', ' ', 'one two three four five', 'Jane Doe', 'john smith', 'my diagnosis', 'secret key',
      'private email', 'number 123', 'funds@bank.test', 'https://elsewhere.invalid/', 'account password',
      'name.jpg', 'incategory:CC-Zero', 'coffee\nshop', 'coffee\u200Bshop', 'c'.repeat(100), null as never
    ]) expect(await lookup(query, 'image', signal(), new Set())).toBeNull()
    expect(await lookup('ocean', 'unknown' as never, signal(), new Set())).toBeNull()
    expect(await lookup('ocean', 'video', AbortSignal.abort(), new Set())).toBeNull()
    expect(request).not.toHaveBeenCalled()
    expect(await readdir(home)).toEqual([])
  })

  it('ranks exact phrases, sanitizes the downloaded image and returns only a portable reference', async () => {
    const { lookup, request } = fixture(url => url.startsWith(API)
      ? results(still('Green_beans.jpg'), still('Coffee_machine.jpg'), still('A_bag_of_coffee_beans.jpg'), still()) : media())
    const used = new Set<string>()
    const ref = await lookup('  coffee   beans  ', 'image', signal(), used)
    expect(request).toHaveBeenCalledTimes(2)
    const api = new URL(String(request.mock.calls[0][0]))
    expect(api.origin + api.pathname).toBe(API)
    expect(api.searchParams.get('gsrsearch')).toBe('coffee beans filetype:bitmap incategory:CC-Zero')
    expect(request.mock.calls[1][0]).toBe(HOST + 'thumb/1/15/Coffee_beans.jpg/1920px-Coffee_beans.jpg')
    for (const [, init] of request.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
      expect([...new Headers(init?.headers).keys()].sort()).toEqual(['accept', 'cache-control', 'user-agent'])
      expect(init?.signal).toBeDefined()
    }
    expect(used).toEqual(new Set([SOURCE + 'Coffee_beans.jpg']))
    expect(ref).toMatch(/^Library\/Images\/Commons Coffee beans - [0-9a-f]{8}\.jpg$/)
    expect(await readFile(join(reelEditorRoot(), ref!), 'utf8')).toBe('clean pixels')
    expect(nativeImage.createFromBuffer).toHaveBeenCalledTimes(1)
  })

  it('skips conflicting licenses, irrelevant content, risky descriptions and undersized images before downloading', async () => {
    const other = still(), restricted = still(), dangerous = still(), tiny = still(), offsite = still()
    other.imageinfo[0].extmetadata.LicenseShortName.value = 'CC BY 4.0'
    restricted.imageinfo[0].extmetadata.Restrictions.value = 'personality rights'
    dangerous.imageinfo[0].extmetadata.ImageDescription.value = '<b>NSFW</b>'
    tiny.imageinfo[0].height = 90
    offsite.imageinfo[0].thumburl = offsite.imageinfo[0].thumburl.replace('upload.', 'private.')
    const { lookup, request } = fixture(() => results(
      other, restricted, dangerous, tiny, offsite, still('Coffeemaker.jpg'), still('Coffee_logo.jpg')
    ))
    expect(await lookup('coffee', 'image', signal(), new Set())).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
    expect(await readdir(home)).toEqual([])
  })

  it('downloads a validated WebM, saves only the muted MP4 with source credits, and drops tracking parameters', async () => {
    const { lookup, request } = fixture(url => url.startsWith(API) ? results(clip()) : video())
    const abort = signal()
    const ref = await lookup('ocean', 'video', abort, new Set())
    expect(ref).toMatch(/^Library\/B-roll\/Commons Bright ocean - [0-9a-f]{8}\.mp4$/)
    const api = new URL(String(request.mock.calls[0][0]))
    expect(api.searchParams.get('gsrsearch')).toBe('ocean filetype:video incategory:CC-Zero')
    expect(api.searchParams.get('prop')).toBe('videoinfo')
    expect(request.mock.calls[1][0]).toBe(HOST + '1/15/Bright_ocean.webm')
    expect(sanitizeStockVideo).toHaveBeenCalledWith(CLIP, { signal: abort })
    const path = join(reelEditorRoot(), ref!)
    expect((await readFile(path)).toString('ascii', 4, 8)).toBe('ftyp')
    const sidecar = await readFile(join(dirname(path), '.' + basename(path) + '.credits.json'), 'utf8')
    expect(JSON.parse(sidecar)).toMatchObject({
      source: SOURCE + 'Bright_ocean.webm', license: 'CC0', title: 'Bright ocean', author: 'Filmmaker', provider: 'Wikimedia Commons'
    })
    expect(sidecar).not.toMatch(/utm_|<b>|thumbnail|download|data:/)
    expect(await readdir(binDir('broll'))).toHaveLength(2)
  })

  it('uses only bounded, exact-name high-resolution WebM derivatives for Ogg originals', async () => {
    const file = 'Ocean_waves.ogv'
    const variant = '1080p.vp9.webm'
    const src = HOST + 'transcoded/7/7c/' + file + '/' + file + '.' + variant
    const derivative = { src, type: 'video/webm; codecs="vp9, opus"', transcodekey: variant, width: 1920, height: 1080, bandwidth: 2000000 }
    const page = clip(file)
    Object.assign(page.videoinfo[0], { mime: 'application/ogg', size: 90000000, derivatives: [
      { ...derivative, src: src.replace('upload.', 'unsafe.') }, { ...derivative, src: src.replace(file, 'Wrong.ogv') },
      { ...derivative, src: src.replace('/7/7c/', '/7/7e/'), bandwidth: 800000000 }, derivative
    ] })
    const { lookup, request } = fixture(url => url.startsWith(API) ? results(page) : video())
    expect(await lookup('ocean', 'video', signal(), new Set())).toMatch(/^Library\/B-roll\//)
    expect(request.mock.calls[1][0]).toBe(src)
  })

  it('rejects unrelated, oversized, malformed, incorrect-license and nonlocal clips before downloading', async () => {
    const wrong = clip(), huge = clip(), long = clip(), different = clip(), malformed = clip(), external = clip()
    wrong.videoinfo[0].extmetadata.License.value = 'cc-by'
    huge.videoinfo[0].size = 25 * 1024 * 1024
    long.videoinfo[0].duration = 950
    different.videoinfo[0].url = HOST + '1/15/Other_ocean.webm'
    malformed.videoinfo[0].url = HOST + '1/15/../Bright_ocean.webm'
    external.videoinfo[0].url = 'https://upload.wikimedia.org@elsewhere.invalid/Bright_ocean.webm'
    const { lookup, request } = fixture(() => results(wrong, huge, long, different, malformed, external, clip('Seashore.webm')))
    expect(await lookup('ocean', 'video', signal(), new Set())).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
    expect(sanitizeStockVideo).not.toHaveBeenCalled()
  })

  it('bounds retry attempts and rejects redirects, misleading MIME types and excessive sizes', async () => {
    for (const kind of ['image', 'video'] as const) {
      const used = new Set<string>()
      const choices = [Response.redirect('https://elsewhere.invalid/', 302), kind === 'image' ? media(PIXELS, 'text/html') : video()]
      choices[1].headers.set('content-length', String(30 * 1024 * 1024))
      const pages = ['ocean', 'ocean_waves', 'ocean_shore'].map(n => kind === 'image' ? still(n + '.jpg') : clip(n + '.webm'))
      const { lookup, request } = fixture(url => url.startsWith(API) ? results(...pages) : choices.shift()!)
      expect(await lookup('ocean', kind, signal(), used)).toBeNull()
      expect(request).toHaveBeenCalledTimes(3)
      expect(used.size).toBe(0)
    }
    expect(nativeImage.createFromBuffer).not.toHaveBeenCalled()
    expect(sanitizeStockVideo).not.toHaveBeenCalled()
    expect(await readdir(home)).toEqual([])
  })

  it('skips duplicate sources and tries the next relevant result if the first image is unusable', async () => {
    const used = new Set<string>()
    const { lookup, request } = fixture(url => {
      if (url.startsWith(API)) return results(still('Ocean.jpg'), still('Ocean.jpg'), still('Ocean_in_winter.jpg'))
      return media(url.includes('/Ocean.jpg/') ? Buffer.from('unusable') : PIXELS)
    })
    expect(await lookup('ocean', 'image', signal(), used)).toContain('Commons Ocean in winter')
    expect(request).toHaveBeenCalledTimes(3)
    expect(used).toEqual(new Set([SOURCE + 'Ocean_in_winter.jpg']))
  })

  it('enforces stream limits without a Content-Length and rejects small actual dimensions', async () => {
    const small = Buffer.from(PIXELS)
    small.writeUInt16BE(50, 15)
    const { lookup } = fixture(url => {
      if (url.startsWith(API)) return results(still('Waves.jpg'), still('Waves_at_night.jpg'))
      return media(url.includes('/Waves.jpg/') ? Buffer.alloc(12 * 1024 * 1024 + 1) : small)
    })
    expect(await lookup('wave', 'image', signal(), new Set())).toBeNull()
    expect(nativeImage.createFromBuffer).not.toHaveBeenCalled()
    expect(await readdir(home)).toEqual([])
  })

  it('reserves sources for concurrent calls and keeps manual results available', async () => {
    const thumb = Buffer.from(PIXELS)
    thumb.writeUInt16BE(180, 15)
    thumb.writeUInt16BE(320, 17)
    const { lookup, request } = fixture(url => url.startsWith(API) ? results(still()) : media(url.includes('/330px-') ? thumb : PIXELS))
    const manual = createStockLibrary({ request, openExternal: async () => {} })
    const [old] = await manual.search('coffee')
    const used = new Set<string>()
    const saved = await Promise.all([lookup('coffee', 'image', signal(), used), lookup('coffee beans', 'image', signal(), used)])
    expect(saved.filter(Boolean)).toHaveLength(1)
    expect(request).toHaveBeenCalledTimes(5)
    await expect(manual.openSource(old.id)).resolves.toBeUndefined()
    expect(await lookup('coffee', 'image', signal(), used)).toBeNull()
    expect(request).toHaveBeenCalledTimes(6)
    expect(await readdir(binDir('images'))).toHaveLength(2)
  })

  it('cancels an in-flight stream and keeps no partial media or reservation', async () => {
    const abort = new AbortController()
    let ready!: () => void
    const started = new Promise<void>(resolve => { ready = resolve })
    const cancel = vi.fn()
    const { lookup } = fixture(url => url.startsWith(API) ? results(clip()) : new Response(new ReadableStream({
      pull: () => ready(), cancel
    }), { headers: { 'Content-Type': 'video/webm' } }))
    const used = new Set<string>()
    const pending = lookup('ocean', 'video', abort.signal, used)
    await started
    abort.abort()
    expect(await pending).toBeNull()
    expect(cancel).toHaveBeenCalled()
    expect(used.size).toBe(0)
    expect(await readdir(home)).toEqual([])
  })

  it('does not write when conversion fails, is interrupted or returns an unexpected format', async () => {
    const { lookup } = fixture(url => url.startsWith(API) ? results(clip()) : video())
    const used = new Set<string>()
    const abort = new AbortController()
    vi.mocked(sanitizeStockVideo).mockRejectedValueOnce(new Error('unreadable')).mockResolvedValueOnce(CLIP)
      .mockImplementationOnce(async () => { abort.abort(); return Buffer.from('0000001866747970', 'hex') })
    expect(await lookup('ocean', 'video', signal(), used)).toBeNull()
    expect(await lookup('ocean', 'video', signal(), used)).toBeNull()
    expect(await lookup('ocean', 'video', abort.signal, used)).toBeNull()
    expect(used.size).toBe(0)
    expect(await readdir(home)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('refuses preplaced folder links in the Library', async () => {
    await mkdir(dirname(binDir('broll')), { recursive: true })
    const elsewhere = join(home, 'other')
    await mkdir(elsewhere)
    await symlink(elsewhere, binDir('broll'), 'dir')
    const { lookup } = fixture(url => url.startsWith(API) ? results(clip()) : video())
    expect(await lookup('ocean', 'video', signal(), new Set())).toBeNull()
    expect(await readdir(elsewhere)).toEqual([])
  })
})

const NASA = 'https://images-api.nasa.gov/search?'
const nasa = 'https://images-assets.nasa.gov/image/PIA1234/PIA1234~'
const nasaResult = () => Response.json({ collection: { items: [{
  data: [{ nasa_id: 'PIA1234', title: 'Mars horizon', media_type: 'image', secondary_creator: 'NASA/JPL' }],
  links: [
    { href: nasa + 'thumb.jpg', rel: 'preview', render: 'image', width: 640, height: 360, size: 40000 },
    { href: nasa + 'large.jpg', rel: 'alternate', render: 'image', width: 1920, height: 1080, size: 114000 }
  ]
}] } })
function previewData() {
  const thumb = Buffer.from(PIXELS)
  thumb.writeUInt16BE(360, 15)
  thumb.writeUInt16BE(640, 17)
  return media(thumb)
}

describe('multiple image services', () => {
  it('finds a NASA image without a Commons response and exposes its terms after reopening the Library', async () => {
    const {lookup,request} = fixture(url => {
      if (url.startsWith(API)) throw Error('offline')
      if (url.startsWith(NASA)) return nasaResult()
      if (url === nasa + 'large.jpg') return media()
      throw Error('unexpected host')
    })
    const ref = await lookup('mars','image', signal(), new Set(), 'all')
    expect(ref).toMatch(/^Library\/Images\/NASA Mars horizon - [a-f0-9]{8}\.jpg$/)
    expect(request).toHaveBeenCalledTimes(3)
    expect(request.mock.calls.every(([,opts]) => opts?.credentials === 'omit' && opts?.redirect === 'error')).toBe(true)
    const {listLibrary} = await import('../src/main/library')
    const images = (await listLibrary()).find(b => b.key === 'images')
    expect(images?.files[0].credit).toMatchObject({provider:'NASA',author:'NASA/JPL',source:'https://images.nasa.gov/details/PIA1234'})
  })

  it('preserves legacy consent and rejects private topics before any provider call', async () => {
    const { lookup, request } = fixture(() => results())
    expect(await lookup('password moon','image',signal(),new Set(),'all')).toBeNull()
    expect(request).not.toHaveBeenCalled()
    expect(await lookup('mars','image',signal(),new Set())).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
    expect(String(request.mock.calls[0][0])).toMatch(/^https:\/\/commons\.wikimedia\.org\//)
  })

  it('retains usable previews when another service fails and can restrict a search to one source', async () => {
    const {request} = fixture(url => {
      if (url.startsWith(NASA)) return nasaResult()
      if (url === nasa+'thumb.jpg') return previewData()
      if (url === nasa+'large.jpg') return media()
      throw Error('offline')
    })
    const openExternal = vi.fn(async () => {})
    const library = createStockLibrary({request, openExternal})
    const [mixed] = await library.search('mars','all')
    expect(mixed.provider).toEqual('NASA')
    request.mockClear()
    const [only] = await library.search('mars','nasa')
    expect(request).toHaveBeenCalledTimes(2)
    expect(only.thumbnail.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(only.license).toContain('NASA')
    expect((await library.importImage(only.id)).credit?.source).toBe('https://images.nasa.gov/details/PIA1234')
    expect(openExternal).not.toHaveBeenCalled()
    await library.openSource(only.id)
    expect(openExternal).toHaveBeenCalledWith('https://images.nasa.gov/details/PIA1234')
  })

  it('routes general photos to Flickr and nature to iNaturalist, keeping video on Commons', async () => {
    const {request, lookup} = fixture(url => url.startsWith(API) ? results() : new Response(null, {status:503}))
    const hosts = () => request.mock.calls.map(([url]) => new URL(String(url)).hostname).sort()
    await lookup('coffee', 'image',signal(),new Set(),'all')
    expect(hosts()).toEqual(['commons.wikimedia.org','www.flickr.com'])
    request.mockClear()
    await lookup('tiger', 'image',signal(),new Set(),'all')
    expect(hosts()).toEqual(['api.inaturalist.org','commons.wikimedia.org'])
    request.mockClear()
    await lookup('tiger', 'video',signal(),new Set(),'all')
    expect(hosts()).toEqual(['commons.wikimedia.org'])
  })
})
