// The public JSON feed omits licensing. Use the documented RSS feed, then independently
// check each candidate's rights and attribution with Flickr's public oEmbed response.
import { photoRelevance, safePhotoText } from './auto-stock'
import type { PhotoCandidate, ReadPhotoJson } from './photo-source'

const FLICKR = 'https://www.flickr.com'
const SOURCE = /^https:\/\/www\.flickr\.com\/photos\/([A-Za-z0-9_@-]{1,100})\/(\d{1,20})\/$/
const JPEG = /^https:\/\/live\.staticflickr\.com\/\d{1,8}\/(\d{1,20})_[a-f0-9]{8,16}(?:_[zcbh])?\.jpg$/

// IDs and URLs must agree. No ND licenses, all-rights-reserved, or inferred permissions
// from a photo's description, tags or membership in a group.
const licenses = new Map<string, { id: string; label: string }>()
for (const [version, by, sa, nc, ncsa] of [['2.0', '4', '5', '2', '1'], ['4.0', '11', '12', '14', '15']]) {
  for (const [slug, id] of [['by', by], ['by-sa', sa], ['by-nc', nc], ['by-nc-sa', ncsa]]) {
    licenses.set('licenses/' + slug + '/' + version, { id, label: 'CC ' + slug.toUpperCase() + ' ' + version })
  }
}
licenses.set('publicdomain/zero/1.0', { id: '9', label: 'CC0' })
licenses.set('publicdomain/mark/1.0', { id: '10', label: 'Public Domain' })

const tokens = (text: string): string[] => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
const plain = (text: unknown) => typeof text === 'string' && !/[<>\p{Cc}\p{Cf}\p{Cs}]|\/\/|\\\\|\b(?:javascript|data|file|mailto):|\bwww\./iu.test(text)
  ? text.trim().replace(/ +/g, ' ').slice(0, 160) : ''

function candidate(item: string, tags: string[]) {
  // Treat the response only as bounded text. Never resolve entities, evaluate markup
  // or follow links from descriptions. Ambiguous or malformed entries are skipped.
  if (item.length > 64 * 1024 || item.split('<link>').length !== 2 || item.split('<creativeCommons:license>').length !== 2) return null
  const source = /<link>([^<>]{1,180})<\/link>/.exec(item)?.[1]
  const page = source && SOURCE.exec(source)
  const license = /<creativeCommons:license>https?:\/\/creativecommons\.org\/([a-z/-]+\/\d\.\d)(?:\/deed(?:\.[a-z-]+)?)?\/?<\/creativeCommons:license>/.exec(item)?.[1]
  const rights = license && licenses.get(license)
  if (!source || !page || !rights) return null
  const media = /<media:content\s+([^<>]{1,1024})\/>/.exec(item)?.[1] ?? ''
  const url = /\burl="([^"]+)"/.exec(media)?.[1]
  if (!url || JPEG.exec(url)?.[1] !== page[2] || !/\btype="image\/jpeg"/.test(media)) return null
  const title = /<title>([^<>]{0,400})<\/title>/.exec(item)?.[1] ?? ''
  const keywords = /<media:category scheme="urn:flickr:tags">([^<>]{0,4096})<\/media:category>/.exec(item)?.[1] ?? ''
  const description = /<media:description[^>]*>([^<]*)<\/media:description>/.exec(item)?.[1] ?? ''
  if (!safePhotoText(title + ' ' + keywords + ' ' + description)) return null
  const titleWords = new Set(tokens(title))
  const keywordsList = tokens(keywords)
  if (!tags.every(tag => titleWords.has(tag) || keywordsList.includes(tag))) return null
  // Tags are a set, not a caption. Count early, explicit subject tags as a weaker
  // signal than a matching title. A tag buried in a long list is for browsing only.
  const salient = keywordsList.length <= 32 && tags.every(tag => keywordsList.slice(0, 12).includes(tag))
  const rank = tags.filter(tag => titleWords.has(tag)).length * 2 + Number(salient)
  return { source, rights, licenseUrl: 'https://creativecommons.org/' + license + '/', url, salient, rank, id: page[2] }
}

interface Embed {
  type?: string
  flickr_type?: string
  license?: string
  license_id?: string | number
  title?: string
  author_name?: string
  author_url?: string
  web_page?: string
  width?: number
  height?: number
  url?: string
}

function verify(entry: NonNullable<ReturnType<typeof candidate>>, data: Embed, query: string): PhotoCandidate | null {
  const { source, licenseUrl, rights, url, salient } = entry
  if (data?.type !== 'photo' || data.flickr_type !== 'photo' || data.web_page !== source || data.url !== url ||
      data.author_url !== source.slice(0, -(entry.id.length + 1)) || String(data.license_id) !== rights.id) return null
  const label = plain(data.license)
  const valid = rights.id === '9' ? /^(CC0(?: 1\.0)?|Public Domain Dedication \(CC0\))$/i.test(label)
    : rights.id === '10' ? /^Public Domain(?: Work| Mark(?: 1\.0)?)?$/i.test(label) : label === rights.label
  const author = plain(data.author_name)
  const title = plain(data.title)
  const { width, height } = data
  if (!valid || !title || !author || !safePhotoText(title) || !width || !height || !Number.isInteger(width) || !Number.isInteger(height)
      || Math.min(width, height) < 320 || width > 2048 || height > 3840) return null
  return {
    credit: { provider: 'Flickr', author, title, source, license: rights.label, licenseUrl },
    mime: 'image/jpeg', preview: url.replace(/(?:_[zcbh])?\.jpg$/, '_m.jpg'), download: url,
    score: photoRelevance(query, title, width, height, salient ? query : '')
  }
}

export async function flickrImages(query: string, signal: AbortSignal, readJson: ReadPhotoJson): Promise<PhotoCandidate[]> {
  if (typeof query !== 'string' || query.length > 100 || /[\p{Cc}\p{Cf}]/u.test(query)) return []
  const tags = [...new Set(tokens(query))]
  if (!tags.length || tags.length > 6 || !safePhotoText(query)) return []
  signal.throwIfAborted()
  const params = new URLSearchParams({ format: 'rss_200', tags: tags.join(','), tagmode: 'all' })
  const feed = await readJson(FLICKR + '/services/feeds/photos_public.gne?' + params, signal, 'rss')
  signal.throwIfAborted()
  if (typeof feed !== 'string' || feed.length > 512 * 1024 || feed.includes('<!')) return []
  const entries = feed.split('<item>', 21).slice(1).map(part => {
    const end = part.indexOf('</item>')
    return end < 0 ? null : candidate(part.slice(0, end), tags)
  }).filter(entry => entry !== null).sort((a, b) => b.rank - a.rank)
  const seen = new Set<string>()
  const found: PhotoCandidate[] = []
  for (const entry of entries) {
    if (seen.size >= 2) break
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    try {
      signal.throwIfAborted()
      const data = await readJson(FLICKR + '/services/oembed/?format=json&url=' + encodeURIComponent(entry.source), signal)
      signal.throwIfAborted()
      const photo = verify(entry, data as Embed, tags.join(' '))
      if (photo) found.push(photo)
    } catch {
      signal.throwIfAborted() // An unavailable or changed photo need not block another match.
    }
  }
  return found.sort((a, b) => b.score - a.score)
}
