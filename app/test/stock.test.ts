import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nativeImage } from 'electron'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { binDir, libraryDir, reelEditorRoot } from '../src/main/paths'
import { listLibrary } from '../src/main/library'
import { createStockLibrary } from '../src/main/stock'
import { setupPaths } from './helpers'

// Simulate only the platform bitmap codec. The URL policy, stream limits, dimension
// preflight, in-memory routing and all library file operations use production code.
vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: vi.fn(() => ({
      isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), toBitmap: () => Buffer.alloc(4)
    })),
    createFromBitmap: vi.fn(() => ({
      toJPEG: () => Buffer.from('clean jpeg'), toPNG: () => Buffer.from('clean png')
    }))
  }
}))

const API = 'https://commons.wikimedia.org/w/api.php'
const THUMB = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/26/Quiet_coast.jpg/330px-Quiet_coast.jpg'
const PAGE = 'https://commons.wikimedia.org/wiki/File:Quiet_coast.jpg'
const PHOTO = THUMB.replace('/330px-', '/1920px-')
// One-pixel headers, including a JPEG APP1 segment that must never reach the renderer or disk.
const jpeg = Buffer.from('ffd8ffe1000645584946ffc0000b080001000101011100ffd9', 'hex')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

function page(url = THUMB, license = 'CC0', index = 1) {
  return {
    ns: 6, title: 'File:Quiet coast.jpg', index,
    imageinfo: [{
      mime: 'image/jpeg', thumburl: url, url: 'https://other.invalid/original.jpg',
      descriptionurl: 'https://other.invalid/page',
      extmetadata: {
        LicenseShortName: { value: license }, License: { value: 'cc0' },
        AttributionRequired: { value: 'false' },
        Artist: { value: '<a href="https://other.invalid/artist">John &amp; Jane</a>' }
      }
    }]
  }
}

function results(...pages: ReturnType<typeof page>[]) {
  return Response.json({ query: { pages: Object.fromEntries(pages.map((item, n) => [100+n, item])) } })
}

function image(bytes: Uint8Array = jpeg, mime = 'image/jpeg') {
  return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': mime } })
}

function fixture(get: (url: string) => Response | Promise<Response> = url => url.startsWith(API) ? results(page()) : image()) {
  const request = vi.fn<typeof fetch>(async (url) => get(String(url)))
  const openExternal = vi.fn(async (_url: string) => {})
  return { ...createStockLibrary({ request, openExternal }), request, openExternal }
}

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'reel-commons-'))
  setupPaths(home)
})
afterEach(async () => {
  vi.clearAllMocks()
  vi.useRealTimers()
  await rm(home, { force: true, recursive: true })
})

describe('explicit Commons photo search', () => {
  it('does nothing on creation, blank input or invalid arguments', async () => {
    const s = fixture()
    expect(await s.search('  ')).toEqual([])
    expect(await s.search(null as never)).toEqual([])
    await expect(s.search('a'.repeat(101))).rejects.toMatchObject({ code: 'STOCK_QUERY' })
    await expect(s.importImage(PHOTO)).rejects.toMatchObject({ code: 'STOCK_EXPIRED' })
    await expect(s.openSource(PAGE)).rejects.toMatchObject({ code: 'STOCK_EXPIRED' })
    expect(s.request).not.toHaveBeenCalled()
    expect(s.openExternal).not.toHaveBeenCalled()
    expect(await readdir(home)).toEqual([])
  })

  it('uses a fixed HTTPS query, filtered thumbnail only, no redirects or credentials', async () => {
    const s = fixture(url => url.startsWith(API) ? results(page(THUMB + '?utm_source=tracking&utm_campaign=preview')) : image())
    const [hit] = await s.search('  côte & ville  ')
    expect(s.request).toHaveBeenCalledTimes(2)
    const url = new URL(String(s.request.mock.calls[0][0]))
    expect(url.origin + url.pathname).toBe(API)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      action: 'query', format: 'json', generator: 'search', gsrnamespace: '6',
      gsrsearch: 'côte & ville filetype:bitmap incategory:CC-Zero', gsrlimit: '10',
      prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: '320'
    })
    expect(s.request.mock.calls[1][0]).toBe(THUMB)
    for (const [,init] of s.request.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
      const headers = new Headers(init?.headers)
      expect([...headers.keys()].sort()).toEqual(['accept', 'cache-control', 'user-agent'])
      expect(headers.get('user-agent')).toBe('ReelEditor/1.0 (https://github.com/dev1niscool/Reel-Editor)')
      expect(init?.signal).toBeDefined()
    }
    expect(hit).toEqual({
      id: expect.stringMatching(/^[a-f0-9-]{36}$/), title: 'Quiet coast', author: 'John & Jane', license: 'CC0', source: PAGE,
      provider: 'Wikimedia Commons', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      thumbnail: 'data:image/jpeg;base64,' + Buffer.from('clean jpeg').toString('base64')
    })
    expect(s.openExternal).not.toHaveBeenCalled()
    hit.source = 'https://other.invalid'
    await s.openSource(hit.id)
    expect(s.openExternal).toHaveBeenCalledWith(PAGE)
    expect(await readdir(home)).toEqual([])
  })

  it('requires a CC0 license and a Commons thumbnail matching that file', async () => {
    const conflicting = page()
    conflicting.imageinfo[0].extmetadata.License.value = 'cc-by'
    const renamed = page()
    renamed.title = 'File:Different file.jpg'
    const s = fixture(() => results(
      page(THUMB, 'CC BY 4.0'), page(THUMB, ''), conflicting, renamed,
      page(THUMB.replace('https:', 'http:')), page(THUMB.replace('.org', '.org.other.invalid')),
      page(THUMB.replace('thumb.', 'someone@thumb.')), page(THUMB.replace('/commons/', '/elsewhere/')),
      page(THUMB.replace('330px-', '1920px-')), page(THUMB.replace('Quiet_coast', 'a%2Fb'))
    ))
    expect(await s.search('ocean')).toEqual([])
    expect(s.request).toHaveBeenCalledTimes(1)
  })

  it('checks the license URL when present and skips a conflicting license', async () => {
    const valid = page()
    const other = page()
    Object.assign(valid.imageinfo[0].extmetadata, { LicenseUrl: { value: 'http://creativecommons.org/publicdomain/zero/1.0/deed.en' } })
    Object.assign(other.imageinfo[0].extmetadata, { LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0/' } })
    const s = fixture(url => url.startsWith(API) ? results(valid, other) : image())
    expect(await s.search('rocks')).toHaveLength(1)
    expect(s.request).toHaveBeenCalledTimes(2)
  })

  it('limits preview requests to ten, with at most three in flight', async () => {
    let active = 0
    let peak = 0
    const s = fixture(async url => {
      if (url.startsWith(API)) return results(...Array.from({length: 18}, () => page()))
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
      return image()
    })
    const pending = s.search('trees')
    await expect(s.search('duplicate')).rejects.toMatchObject({code: 'STOCK_BUSY'})
    expect(await pending).toHaveLength(10)
    expect(peak).toBe(3)
    expect(s.request).toHaveBeenCalledTimes(11)
  })

  it('does not reveal a query on failure or follow redirects', async () => {
    const s = fixture(url => { throw new Error(url) })
    await expect(s.search('private')).rejects.toEqual({code: 'STOCK_SEARCH', userMessage: expect.not.stringContaining('private')})
    const redirected = fixture(() => Response.redirect('https://other.invalid/', 302))
    await expect(redirected.search('trees')).rejects.toMatchObject({ code: 'STOCK_SEARCH' })
    expect(redirected.request).toHaveBeenCalledTimes(1)
  })

  it('skips bad previews and rejects oversized or incorrectly labeled images before decoding', async () => {
    const huge = Buffer.from(jpeg)
    huge.writeUInt16BE(65000, 15)
    const choices = [
      image(huge), image(jpeg, 'text/html'), image(new Uint8Array(512*1024+1)),
      image(Buffer.from('invalid')), Response.redirect('https://other.invalid/', 302), image()
    ]
    const s = fixture(url => url.startsWith(API) ? results(...choices.map(() => page())) : choices.shift()!)
    expect(await s.search('sea')).toHaveLength(1)
    expect(nativeImage.createFromBuffer).toHaveBeenCalledTimes(1)
  })

  it('expires results after a new search or thirty minutes, without any refresh request', async () => {
    vi.useFakeTimers({toFake: ['Date']})
    const s = fixture()
    const [a] = await s.search('one')
    const [b] = await s.search('two')
    await expect(s.openSource(a.id)).rejects.toMatchObject({code: 'STOCK_EXPIRED'})
    vi.setSystemTime(Date.now() + 30 * 60_000)
    await expect(s.importImage(b.id)).rejects.toMatchObject({code: 'STOCK_EXPIRED'})
    expect(s.request).toHaveBeenCalledTimes(4)
    expect(s.openExternal).not.toHaveBeenCalled()
  })
})

describe('explicit Commons photo import', () => {
  it('imports only the 1920 px variant, writes clean pixels with hidden credits and never overwrites', async () => {
    const s = fixture()
    const [hit] = await s.search('kayaking')
    const first = await s.importImage(hit.id)
    expect(s.request.mock.calls[2][0]).toBe(PHOTO)
    expect(first.path).toBe(join(binDir('images'), first.name))
    expect(first.url).toMatch(/^reel-media:\/\//)
    expect(await readFile(first.path, 'utf8')).toBe('clean jpeg')
    const credits = await readFile(join(binDir('images'), '.' + first.name + '.credits.json'), 'utf8')
    expect(JSON.parse(credits)).toMatchObject({license: 'CC0', source: PAGE, author: 'John & Jane', title: 'Quiet coast'})
    expect(credits).not.toMatch(/kayaking|EXIF|thumbnail|data:/)
    expect((await listLibrary()).find(b => b.key === 'images')?.files).toEqual([first])
    await writeFile(first.path, 'my edited copy')
    expect((await s.importImage(hit.id)).path).not.toBe(first.path)
    expect(await readFile(first.path, 'utf8')).toBe('my edited copy')
  })

  it('rejects redirects and oversized import headers before saving anything', async () => {
    const s = fixture()
    const [entry] = await s.search('trees')
    s.request.mockResolvedValueOnce(Response.redirect('https://other.invalid/', 302))
    await expect(s.importImage(entry.id)).rejects.toMatchObject({code: 'STOCK_IMPORT'})
    const tooLarge = image()
    tooLarge.headers.set('content-length', String(13 * 1024 * 1024))
    s.request.mockResolvedValueOnce(tooLarge)
    await expect(s.importImage(entry.id)).rejects.toMatchObject({code: 'STOCK_IMPORT'})
    expect(nativeImage.createFromBuffer).toHaveBeenCalledTimes(1)
    expect(await readdir(home)).toEqual([])
  })

  it('supports valid upload.wikimedia.org PNG thumbnails and rejects oversized imports', async () => {
    const url = THUMB.replace('thumb.', 'upload.').replaceAll('.jpg', '.png')
    const data = page(url)
    data.title = 'File:Quiet coast.png'
    data.imageinfo[0].mime = 'image/png'
    const s = fixture(u => u.startsWith(API) ? results(data) : image(png, 'image/png'))
    const [entry] = await s.search('river')
    expect(entry.thumbnail).toMatch(/^data:image\/png;base64,/)
    const huge = Buffer.from(png)
    huge.writeUInt32BE(100_000, 20)
    s.request.mockResolvedValueOnce(image(huge, 'image/png'))
    await expect(s.importImage(entry.id)).rejects.toMatchObject({code: 'STOCK_IMPORT'})
    expect(await readdir(home)).toEqual([])
    const saved = await s.importImage(entry.id)
    expect(await readFile(saved.path, 'utf8')).toBe('clean png')
  })

  it.skipIf(process.platform === 'win32')('refuses a library symlink before creating the Images folder', async () => {
    const s = fixture()
    const [entry] = await s.search('sky')
    await mkdir(reelEditorRoot())
    const outside = join(home, 'other')
    await mkdir(outside)
    await symlink(outside, libraryDir(), 'dir')
    await expect(s.importImage(entry.id)).rejects.toMatchObject({code: 'STOCK_IMPORT'})
    expect(await readdir(outside)).toEqual([])
  })
})

it('opens Google Images only on request with the subject encoded as one search parameter', async () => {
  const service = fixture()
  await expect(service.search('cloud','https://example.org' as never)).rejects.toMatchObject({code:'STOCK_QUERY'})
  await expect(service.googleImages(' ')).rejects.toMatchObject({code:'STOCK_QUERY'})
  await expect(service.googleImages('a'.repeat(101))).rejects.toMatchObject({code:'STOCK_QUERY'})
  expect(service.openExternal).not.toHaveBeenCalled()
  await service.googleImages(' moon &safe=off #sky ')
  expect(service.openExternal).toHaveBeenCalledTimes(1)
  const url = new URL(service.openExternal.mock.calls[0][0])
  expect(url.origin+url.pathname).toBe('https://www.google.com/search')
  expect(Object.fromEntries(url.searchParams)).toEqual({q:'moon &safe=off #sky',udm:'2',safe:'active'})
  expect(service.request).not.toHaveBeenCalled()
})
