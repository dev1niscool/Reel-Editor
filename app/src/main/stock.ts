// Manual photo browsing accepts search text and opaque result IDs. Optional first-edit
// lookups use a separate service. Neither accepts URLs, library paths or supplied credits.
import { nativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { LibraryFile, PhotoSource, ReelApi, StockImage, VisualCredit } from '../shared/api'
import { binDir, reelEditorRoot } from './paths'
import { mediaUrl } from './media-url'
import { ensureLocalDirectory } from './local-files'
import { photoSize, qualitySize, relevance, stockTopic, videoDownload, VIDEO_LIMIT, type StockInfo, type StockKind } from './auto-stock'
import { sanitizeStockVideo } from './stock-video'
import { nasaImages, nasaTopic } from './nasa-images'
import { natureImages, natureTopic } from './nature-images'
import { flickrImages } from './flickr-images'
import type { PhotoCandidate, ReadPhotoJson } from './photo-source'

const COMMONS = 'https://commons.wikimedia.org'
const USER_AGENT = 'ReelEditor/1.0 (https://github.com/dev1niscool/Reel-Editor)'
const RESULTS = 10
const PREVIEW_BYTES = 512 * 1024
const IMPORT_BYTES = 12 * 1024 * 1024
const CACHE_MS = 30 * 60_000
const error = (code: string, userMessage: string) => ({ code, userMessage })
const invalid = () => error('STOCK_INVALID', 'The source did not return a usable image.')

interface Options {
  request: typeof fetch
  openExternal: (url: string) => Promise<void>
}

type Mime = 'image/jpeg' | 'image/png'
type Credits = VisualCredit
type Candidate = Omit<PhotoCandidate, 'score'>
type SearchService = Exclude<PhotoSource, 'all'>

interface Page {
  ns?: number
  index?: number
  title?: string
  imageinfo?: StockInfo[]
  videoinfo?: StockInfo[]
}

function searchUrl(query: string, automatic?: StockKind): string {
  const video = automatic === 'video'
  const params = new URLSearchParams({
    action: 'query', format: 'json', generator: 'search', gsrnamespace: '6',
    gsrsearch: query + (video ? ' filetype:video' : ' filetype:bitmap') + ' incategory:CC-Zero', gsrlimit: String(RESULTS),
    ...(video ? { prop: 'videoinfo', viprop: 'url|mime|size|extmetadata|derivatives' }
      : { prop: 'imageinfo', iiprop: automatic ? 'url|mime|size|extmetadata' : 'url|mime|extmetadata', iiurlwidth: '320' })
  })
  return COMMONS + '/w/api.php?' + params
}

// Artist is commonly an HTML link. Only keep a short plain-text label, never attributes.
function artist(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.slice(0, 4096).replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&nbsp;/gi, ' ')
    .replace(/[<>\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
}

function commonsFile(page: Page, info: StockInfo) {
  const meta = info?.extmetadata
  if (page?.ns !== 6 || typeof page.title !== 'string' || !page.title.startsWith('File:')) return null
  // Category membership alone does not guarantee CC0. Discard conflicting license data.
  if (meta?.LicenseShortName?.value !== 'CC0' || (meta.License && meta.License.value !== 'cc0')
      || (meta.LicenseUrl && !/^https?:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0(?:\/|$)/.test(meta.LicenseUrl.value ?? ''))
      || (meta.AttributionRequired && meta.AttributionRequired.value !== 'false') || meta.Restrictions?.value) return null
  const file = page.title.slice(5).replaceAll(' ', '_')
  if (!file || file.length > 255 || /[\\/%?#<>:\p{Cc}\p{Cf}\p{Cs}]/u.test(file)) return null
  const title = file.replace(/\.[^.]+$/, '').replaceAll('_', ' ').trim()
  const source = COMMONS + '/wiki/File:' + encodeURIComponent(file)
  const credit = { title, author: artist(meta.Artist?.value) || 'Unknown creator', license: 'CC0', source,
    provider: 'Wikimedia Commons', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' }
  return { file, credit }
}

function candidate(page: Page): Candidate | null {
  const info = page?.imageinfo?.[0]
  if (!info || (info.mime !== 'image/jpeg' && info.mime !== 'image/png') || typeof info.thumburl !== 'string') return null
  const entry = commonsFile(page, info)
  if (!entry) return null
  const { file, credit } = entry
  if (!(info.mime === 'image/jpeg' ? /\.jpe?g$/i : /\.png$/i).test(file)) return null
  try {
    const u = new URL(info.thumburl)
    if (u.origin !== 'https://thumb.wikimedia.org' && u.origin !== 'https://upload.wikimedia.org') return null
    if (u.username || u.password || u.hash) return null
    const path = /^\/wikipedia\/commons\/thumb\/([0-9a-f])\/\1[0-9a-f]\/([^/]+)\/(320|330)px-([^/]+)$/.exec(u.pathname)
    if (!path || decodeURIComponent(path[2]) !== file || decodeURIComponent(path[4]) !== file) return null
    // Never follow supplied originals, description links, UTM parameters or arbitrary sizes.
    const preview = u.origin + u.pathname
    const download = preview.slice(0, preview.lastIndexOf('/') + 1) + '1920px-' + path[4]
    return { credit, mime: info.mime, preview, download }
  } catch {
    return null
  }
}

async function read(request: typeof fetch, url: string, mime: string, limit: number, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted()
  const accepted = mime === 'rss' ? ['text/xml', 'application/rss+xml', 'application/xml'] : [mime]
  const response = await request(url, {
    method: 'GET', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: { 'User-Agent': USER_AGENT, Accept: accepted.join(', '), 'Cache-Control': 'no-store' }, signal
  })
  const reader = response.body?.getReader()
  if (!reader) throw invalid()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (response.status !== 200 || response.redirected || (response.url && response.url !== url)
      || !accepted.includes(response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '')
      || Number(response.headers.get('content-length')) > limit) throw invalid()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > limit) throw invalid() // includes responses without Content-Length and decompressed data
      chunks.push(value)
    }
    return Buffer.concat(chunks, size)
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
  }
}

async function pagesFor(request: typeof fetch, query: string, signal: AbortSignal, automatic?: StockKind) {
  const json = await read(request, searchUrl(query, automatic), 'application/json', 1024 * 1024, signal)
  const data: { error?: unknown; query?: { pages?: Record<string, Page> } } = JSON.parse(json.toString('utf8'))
  if (data.error) throw invalid()
  return Object.values(data.query?.pages ?? {}).slice(0, RESULTS).sort((a,b) => (a?.index ?? 0) - (b?.index ?? 0))
}

// Bound memory before invoking the image decoder. Accept PNG and ordinary 8-bit JPEG headers.
function dimensions(data: Buffer, mime: Mime): [number, number] {
  if (mime === 'image/png') {
    if (data.length < 33 || data.readBigUInt64BE() !== 0x89504e470d0a1a0an
        || data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR') throw invalid()
    return [data.readUInt32BE(16), data.readUInt32BE(20)]
  }
  if (data.length < 12 || data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) throw invalid()
  let i = 2
  while (i + 4 < data.length && data[i++] === 0xff) {
    while (data[i] === 0xff) i++
    const marker = data[i++]
    if (i + 2 > data.length || marker === 0xda || marker === 0xd9) break
    const length = data.readUInt16BE(i)
    if (length < 2 || i + length > data.length) break
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4) {
      if (marker > 0xc2 || length < 8 || data[i+2] !== 8) break
      return [data.readUInt16BE(i+5), data.readUInt16BE(i+3)]
    }
    i += length
  }
  throw invalid()
}

async function picture(request: typeof fetch, item: Candidate, preview: boolean, signal: AbortSignal, automatic = false): Promise<Buffer> {
  const limit = preview ? PREVIEW_BYTES : IMPORT_BYTES
  const raw = await read(request, preview ? item.preview : item.download, item.mime, limit, signal)
  const [width, height] = dimensions(raw, item.mime)
  const commons = item.credit.provider === 'Wikimedia Commons'
  const maxWidth = preview ? (commons ? 330 : 640) : (commons ? 1920 : 2048)
  if (!width || !height || width > maxWidth || height > (preview ? 1000 : 3840) || width * height > 8_000_000) throw invalid()
  const smallCard = item.credit.provider === 'Flickr' || item.credit.provider === 'iNaturalist'
  if (automatic && !(smallCard ? photoSize : qualitySize)(width, height)) throw invalid()
  const image = nativeImage.createFromBuffer(raw)
  const size = image.getSize()
  if (image.isEmpty() || size.width !== width || size.height !== height) throw invalid()
  // Use a fresh bitmap. Returning the input PNG could also return its text, EXIF and GPS data.
  const pixels = nativeImage.createFromBitmap(image.toBitmap(), { width, height })
  const clean = item.mime === 'image/png' ? pixels.toPNG() : pixels.toJPEG(preview ? 82 : 92)
  if (!clean.length || clean.length > limit) throw invalid()
  return clean
}

async function save(item: { credit: Credits; mime: Mime | 'video/mp4' }, data: Buffer, signal?: AbortSignal): Promise<LibraryFile> {
  signal?.throwIfAborted()
  const root = reelEditorRoot()
  const dir = binDir(item.mime === 'video/mp4' ? 'broll' : 'images')
  await ensureLocalDirectory(root)
  await ensureLocalDirectory(dir, root)
  signal?.throwIfAborted()
  const title = item.credit.title.replace(/[^\p{L}\p{N} -]+/gu, ' ').replace(/\s+/g, ' ').slice(0, 50).trim()
  const suffix = item.mime === 'video/mp4' ? 'mp4' : item.mime === 'image/png' ? 'png' : 'jpg'
  const credit = item.credit
  const provider = credit.provider === 'Wikimedia Commons' ? 'Commons' : credit.provider
  if (!['Commons', 'NASA', 'iNaturalist', 'Flickr'].includes(provider)) throw invalid()
  const name = provider + ' ' + title + ' - ' + randomUUID().slice(0, 8) + '.' + suffix
  const path = join(dir, name)
  const sidecar = join(dir, '.' + name + '.credits.json')
  const file = await fs.open(path, 'wx', 0o600)
  let credits: fs.FileHandle | undefined
  let complete = false
  try {
    credits = await fs.open(sidecar, 'wx', 0o600)
    await credits.writeFile(JSON.stringify(credit, null, 2) + '\n', { signal })
    await file.writeFile(data, { signal })
    const st = await file.stat()
    signal?.throwIfAborted()
    complete = true
    return { name, path, credit: { ...credit }, size: st.size, url: mediaUrl(path, st.mtimeMs), modifiedAt: st.mtime.toISOString() }
  } finally {
    await Promise.all([file.close(), credits?.close()])
    if (!complete) {
      await fs.unlink(path).catch(() => {})
      if (credits) await fs.unlink(sidecar).catch(() => {})
    }
  }
}

const external = { flickr: flickrImages, nasa: nasaImages, inaturalist: natureImages }
const services: SearchService[] = ['commons', 'flickr', 'nasa', 'inaturalist']

function parseQuery(value: unknown) {
  const query = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (query.length > 100 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(query)) throw error('STOCK_QUERY', 'Use up to 100 characters for your search.')
  return query
}

// Parsers construct fixed provider endpoints. All metadata and pixels go through
// the same bounded, credential-free transport. A failed service is isolated.
function metadata(request: typeof fetch): ReadPhotoJson {
  return async (url, signal, format) => {
    const raw = await read(request, url, format ?? 'application/json', 2 * 1024 * 1024, signal)
    const text = raw.toString('utf8')
    return format === 'rss' ? text : JSON.parse(text)
  }
}

async function manualPhotos(request: typeof fetch, query: string, source: PhotoSource, deadline: AbortSignal): Promise<Candidate[]> {
  const selected = source === 'all' ? services : [source]
  const groups = await Promise.allSettled(selected.map(async service => {
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(8000)])
    if (service === 'commons') {
      const pages = await pagesFor(request, query, signal)
      return pages.map(candidate).filter(item => item !== null)
    }
    return external[service](query, signal, metadata(request))
  }))
  if (groups.every(g => g.status === 'rejected')) throw invalid()
  // Round-robin prevents the first source from occupying every preview slot.
  const photos: Candidate[] = []
  for (let i = 0; i < RESULTS; i++) {
    for (const group of groups) {
      if (group.status === 'fulfilled' && group.value[i]) photos.push(group.value[i])
      if (photos.length === RESULTS) return photos
    }
  }
  return photos
}

export function createStockLibrary({ request, openExternal }: Options): ReelApi['stock'] {
  const results = new Map<string, Candidate>()
  let expires = 0
  let searching = false
  let importing = false
  const lookup = (id: string): Candidate => {
    if (Date.now() >= expires) results.clear()
    const entry = results.get(id)
    if (!entry) throw error('STOCK_EXPIRED', 'Please search again to select a photo.')
    return entry
  }

  return {
    async googleImages(input) {
      const q = parseQuery(input)
      if (!q) throw error('STOCK_QUERY', 'Enter a subject to search.')
      const params = new URLSearchParams({ udm: '2', safe: 'active', q })
      try { await openExternal('https://www.google.com/search?' + params) }
      catch { throw error('STOCK_SOURCE', 'Could not open Google Images in your browser.') }
    },
    async search(input, source = 'commons') {
      const query = parseQuery(input)
      if (!query) return []
      if (source !== 'all' && !services.includes(source)) throw error('STOCK_QUERY', 'Select a listed image source.')
      if (searching) throw error('STOCK_BUSY', 'Please wait for your previous search to finish.')
      searching = true
      try {
        const deadline = AbortSignal.timeout(18_000)
        const items = await manualPhotos(request, query, source, deadline)
        const found = new Map<string, Candidate>()
        const previews: StockImage[] = []
        let next = 0
        // Never let one slow thumbnail block the rest or create an unbounded batch.
        const worker = async (): Promise<void> => {
          while (next < items.length && !deadline.aborted) {
            const index = next++
            const item = items[index]
            try {
              const data = await picture(request, item, true, AbortSignal.any([deadline, AbortSignal.timeout(6500)]))
              const id = randomUUID()
              found.set(id, item)
              previews[index] = { id, ...item.credit, thumbnail: 'data:' + item.mime + ';base64,' + data.toString('base64') }
            } catch { /* An individual missing or invalid thumbnail is skipped. */ }
          }
        }
        await Promise.all([worker(), worker(), worker()])
        if (items.length && !found.size) throw invalid()
        results.clear()
        for (const [id, item] of found) results.set(id, item)
        expires = Date.now() + CACHE_MS
        return previews.filter(Boolean)
      } catch {
        // Fetch errors can contain the query or URL. Never surface or log them.
        throw error('STOCK_SEARCH', 'Could not get photos from the selected sources. Check your connection and try again.')
      } finally {
        searching = false
      }
    },
    async importImage(id) {
      const item = lookup(id)
      if (importing) throw error('STOCK_BUSY', 'Please wait for your previous photo to finish saving.')
      importing = true
      try {
        const image = await picture(request, item, false, AbortSignal.timeout(20_000))
        return await save(item, image)
      } catch {
        throw error('STOCK_IMPORT', 'Could not save this photo to your image library. Try another photo or check available space.')
      } finally {
        importing = false
      }
    },
    async openSource(id) {
      const item = lookup(id)
      try { await openExternal(item.credit.source) }
      catch { throw error('STOCK_SOURCE', 'Could not open this photo’s page in your browser.') }
    }
  }
}

type AutomaticCandidate = Candidate | { mime: 'video/webm'; credit: Credits; download: string }

function autoCandidate(page: Page, topic: string, kind: StockKind): { item: AutomaticCandidate; score: number } | null {
  const info = kind === 'image' ? page?.imageinfo?.[0] : page?.videoinfo?.[0]
  if (!info) return null
  if (kind === 'image') {
    const item = candidate(page)
    if (!item) return null
    const score = relevance(topic, item.credit.title, info)
    if (score <= 0) return null
    // Fit the largest supported Commons thumbnail to the source. Never fetch an original.
    const width = info.width! >= 1920 ? 1920 : info.width! >= 1280 ? 1280 : 960
    item.download = item.download.replace('/1920px-', '/' + width + 'px-')
    return { item, score }
  }
  const entry = commonsFile(page, info)
  if (!entry) return null
  const score = relevance(topic, entry.credit.title, info)
  if (score <= 0) return null
  const download = videoDownload(info, entry.file)
  return download ? { item: { mime: 'video/webm', credit: entry.credit, download }, score } : null
}

type Ranked = { item: AutomaticCandidate; score: number }

async function automaticMatches(request: typeof fetch, topic: string, kind: StockKind, signal: AbortSignal, expanded: boolean) {
  const commons = async (): Promise<Ranked[]> => {
    const pages = await pagesFor(request, topic, signal, kind)
    return pages.map(page => autoCandidate(page, topic, kind)).filter(option => option !== null)
  }
  const tasks = [commons()]
  // Keep each automatic subject to one specialist or general photo service
  // alongside Commons. No Google search or arbitrary web fetch in the edit loop.
  if (expanded && kind === 'image') {
    const search = nasaTopic(topic) ? nasaImages : natureTopic(topic) ? natureImages : flickrImages
    const bonus = search === flickrImages ? 0 : 18
    tasks.push(search(topic, signal, metadata(request)).then(items => items
      .filter(item => item.score > 0).map(item => ({ item, score: item.score + bonus }))))
  }
  const ranked = (await Promise.all(tasks.map(task => task.catch(() => [])))).flat()
  ranked.sort((a,b) => b.score - a.score)
  // If the top download fails, give a different provider a chance.
  const other = ranked.findIndex(entry => entry.item.credit.provider !== ranked[0].item.credit.provider)
  if (other > 1) ranked.splice(1, 0, ranked.splice(other, 1)[0])
  return ranked
}

/** One optional first-edit lookup. No renderer state, browsing history or persistent query cache.
 * The caller controls consent, the edit-wide deadline and the shared set of reserved source pages. */
export function createAutoStock(request: typeof fetch) {
  return async (query: string, kind: StockKind, signal: AbortSignal, used: Set<string>, imageSources: 'commons' | 'all' = 'commons'): Promise<string | null> => {
    const topic = stockTopic(query)
    if (!topic || (kind !== 'image' && kind !== 'video') || signal.aborted) return null
    const network = () => AbortSignal.any([signal, AbortSignal.timeout(9000)])
    try {
      const root = reelEditorRoot()
      const options = await automaticMatches(request, topic, kind, network(), imageSources === 'all')
      const tried = new Set<string>()
      for (const { item } of options) {
        if (signal.aborted || tried.size === 2 || root !== reelEditorRoot()) break
        const source = item.credit.source
        if (used.has(source) || tried.has(source)) continue
        tried.add(source)
        used.add(source) // Reserve before awaiting the download, including concurrent searches.
        try {
          const video = item.mime === 'video/webm'
          let data: Buffer
          if (video) {
            const raw = await read(request, item.download, item.mime, VIDEO_LIMIT, network())
            if (raw.length < 16 || raw.readUInt32BE() !== 0x1a45dfa3) throw invalid()
            data = await sanitizeStockVideo(raw, { signal })
            if (data.length > 10 * 1024 * 1024 || data.toString('ascii', 4, 8) !== 'ftyp') throw invalid()
          } else {
            data = await picture(request, item, false, network(), true)
          }
          if (root !== reelEditorRoot()) throw invalid()
          const file = await save({ credit: item.credit, mime: video ? 'video/mp4' : item.mime }, data, signal)
          return (video ? 'Library/B-roll/' : 'Library/Images/') + file.name
        } catch {
          used.delete(source)
        }
      }
    } catch { /* Search failure is optional. Never log queries, request URLs or media. */ }
    return null
  }
}
