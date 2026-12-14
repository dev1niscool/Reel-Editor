// NASA Image and Video Library. The caller owns the single bounded JSON request,
// the opt-in decision, and the subsequent image decoding and metadata removal.
import { photoRelevance, safePhotoText } from './auto-stock'
import type { PhotoCandidate, ReadPhotoJson } from './photo-source'

const terms = 'https://www.nasa.gov/nasa-brand-center/images-and-media/'
const subjects = new Set((
  'space universe cosmos galaxy galaxies nebula nebulae asteroid asteroids comet comets meteor meteors meteorite ' +
  'star stars exoplanet exoplanets planet planets sun moon moons earth mars mercury venus jupiter saturn uranus ' +
  'neptune pluto eclipse aurora supernova supernovae pulsar quasar constellation constellations astronomy ' +
  'astronaut astronauts cosmonaut telescope spacecraft spaceship shuttle rocket rockets satellite satellites ' +
  'apollo nasa hubble jwst iss voyager artemis spacewalk spacewalking andromeda titan enceladus europa'
).split(' '))
const qualifiers = new Set((
  'solar lunar martian planetary cosmic outer deep night sky orbit orbiting orbital surface rings mission crater ' +
  'craters full crescent red blue total partial dust cloud clouds spiral cluster field from above rover station ' +
  'walk launch launching liftoff landing module exploration observatory milky way black hole holes flares flare ' +
  'system distant glowing bright rocky dark new rising landscape terrain core transit interstellar view curiosity perseverance'
).split(' '))

/** Additional routing check for already sanitized automatic topics. Manual search is separate. */
export function nasaTopic(topic: string): boolean {
  if (typeof topic !== 'string' || topic.length > 64 || !/^[a-z]+(?: [a-z]+){0,3}$/i.test(topic)) return false
  const phrase = topic.toLowerCase()
  if (/^(?:milky way|black holes?|solar system|northern lights|southern lights|aurora borealis|solar flares?|night sky|james webb(?: space telescope)?)$/.test(phrase)) return true
  const words = phrase.split(' ')
  return words.some(w => subjects.has(w)) && words.every(w => subjects.has(w) || qualifiers.has(w))
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function label(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1024) return ''
  return value.replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&nbsp;/gi, ' ').replace(/[<>\p{Cc}\p{Cf}\p{Cs}]/gu, ' ')
    .replace(/\s+/g, ' ').trim()
}

interface Picture { url: string; width: number; height: number }

// Accept only named JPEG renditions for this exact ID. The collection contains
// HTTP links, unrelated metadata, and sometimes enormous TIFF and PNG originals.
function pictures(id: string, links: unknown[]) {
  const prefix = 'https://images-assets.nasa.gov/image/' + id + '/' + id + '~'
  const valid = new Map<string, Picture>()
  for (const link of links.slice(0, 12)) {
    if (!record(link) || link.render !== 'image' || typeof link.href !== 'string' || !link.href.startsWith(prefix)) continue
    const part = link.href.slice(prefix.length)
    if (!['thumb.jpg', 'small.jpg', 'medium.jpg', 'large.jpg', 'orig.jpg'].includes(part)) continue
    const { width, height, size } = link
    if (typeof width !== 'number' || typeof height !== 'number' || typeof size !== 'number' ||
        ![width, height, size].every(n => Number.isSafeInteger(n) && n > 0)) continue
    const preview = part === 'thumb.jpg' || part === 'small.jpg'
    const rel = part === 'thumb.jpg' ? 'preview' : part === 'orig.jpg' ? 'canonical' : 'alternate'
    if (link.rel !== rel || width > (preview ? 640 : 2048) || height > (preview ? 1000 : 3840) ||
        size > (preview ? 512 * 1024 : 12 * 1024 * 1024) || Math.min(width, height) < (preview ? 90 : 400) ||
        (!preview && Math.max(width, height) < 800)) continue
    valid.set(part, { url: prefix + part, width, height })
  }
  const preview = valid.get('thumb.jpg') ?? valid.get('small.jpg')
  const download = valid.get('large.jpg') ?? valid.get('orig.jpg') ?? valid.get('medium.jpg')
  return preview && download ? { preview, download } : null
}

const restricted = /©|&copy;|&#(?:169|x0*a9);|\b(?:copyright\w*|all rights reserved|permission required|used with permission|trademark\w*|insignia|logotypes?|logos?|watermark\w*)\b/i
// Agency event photos and annotated composites may have an exact keyword
// match without showing the requested celestial object or mission itself.
const manualOnly = /\b(?:award|interview|conference|celebrat\w*|ceremony|memorial\w*|portrait|exhibit|briefing|panel|anniversary|poster|training|mockup|workshop|presentation|montage|triptych|experiment|symposium|wreath|candidates?|practice\w*|selfie|range supports)\b/i

function candidate(item: unknown, topic: string): PhotoCandidate | null {
  if (!record(item) || !Array.isArray(item.data) || item.data.length !== 1 || !Array.isArray(item.links)) return null
  const data = item.data[0]
  if (!record(data) || data.media_type !== 'image' || data.copyright || data.license || data.restrictions || data.rights) return null
  const id = data.nasa_id
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) return null
  const title = label(data.title)
  const credits = [label(data.photographer), label(data.secondary_creator)].filter(x => x && !/^n\/?a$/i.test(x))
  // Some historical JSC photographs have only a terminal "Photo credit: NASA".
  // A center code or an incidental mention of the agency isn't an attribution.
  if (!credits.length && typeof data.description === 'string' && /\b(?:photo|image) credit:\s*NASA\.?\s*$/i.test(data.description)) {
    credits.push('NASA')
  }
  const author = [...new Set(credits)].join(' · ')
  // NASA hosts third-party work too. Require explicit NASA attribution and keep
  // the original joint credit intact. The credit links to NASA's usage guidelines.
  if (!title || title.length > 240 || author.length > 300 || !/\bNASA\b/i.test(author)) return null
  const descriptions = [data.description, data.description_508].filter((v): v is string => typeof v === 'string')
  const description = descriptions.join(' ')
  const keywords = Array.isArray(data.keywords) ? data.keywords.slice(0, 100).map(label).join(' ') : ''
  const text = [title, author, description, keywords].join(' ')
  if (text.length > 32_768 || restricted.test(text) || !safePhotoText(text)) return null
  const files = pictures(id, item.links)
  if (!files) return null
  const { preview, download } = files
  const match = topic === 'rocket launch' ? title.replace(/\brocket test launch\b/i, 'rocket launch') : title
  const score = topic && !manualOnly.test(title.replaceAll('_', ' '))
    ? photoRelevance(topic, match, download.width, download.height, description) : 0
  return {
    credit: {
      provider: 'NASA', title, author, source: 'https://images.nasa.gov/details/' + id,
      license: 'NASA Media Usage Guidelines', licenseUrl: terms
    },
    mime: 'image/jpeg', preview: preview.url, download: download.url, score
  }
}

export async function nasaImages(query: string, signal: AbortSignal, readJson: ReadPhotoJson): Promise<PhotoCandidate[]> {
  signal.throwIfAborted()
  if (typeof query !== 'string' || !query.trim() || query.length > 100 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(query)) return []
  query = query.trim()
  const params = new URLSearchParams({ q: query, media_type: 'image', page_size: '32' })
  // A plain Mars search often returns dozens of photos from a public event on Earth.
  if (/^mars$/i.test(query)) params.set('center', 'JPL')
  const response = await readJson('https://images-api.nasa.gov/search?' + params, signal)
  signal.throwIfAborted()
  if (!record(response) || !record(response.collection) || !Array.isArray(response.collection.items)) return []
  const topic = nasaTopic(query) ? query.toLowerCase() : ''
  const unique = new Map<string, PhotoCandidate>()
  for (const item of response.collection.items.slice(0, 32)) {
    const result = candidate(item, topic)
    if (result && !unique.has(result.credit.source)) unique.set(result.credit.source, result)
  }
  return [...unique.values()].sort((a, b) => b.score - a.score).slice(0, 10)
}
