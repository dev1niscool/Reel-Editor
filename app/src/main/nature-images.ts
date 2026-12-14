// iNaturalist API v2. Request only the taxon, credit and photo metadata needed
// for this search. Never request observer locations, descriptions or comments.
import { setTimeout as delay } from 'node:timers/promises'
import { photoRelevance, safePhotoText } from './auto-stock'
import type { PhotoCandidate, ReadPhotoJson } from './photo-source'

const api = 'https://api.inaturalist.org/v2/'
const photos = 'https://inaturalist-open-data.s3.amazonaws.com/photos/'
const fields = [
  'quality_grade', 'spam', 'flags', 'user.login', 'taxon.id', 'taxon.ancestor_ids', 'taxon.name',
  'taxon.preferred_common_name', 'photos.id', 'photos.license_code', 'photos.attribution', 'photos.url',
  'photos.original_dimensions.width', 'photos.original_dimensions.height', 'photos.hidden', 'photos.flags',
  'photos.moderator_actions', 'annotations.controlled_attribute_id', 'annotations.controlled_value_id'
].join(',')

const subjects = new Set((
  'wildlife animal mammal cat dog horse rabbit bear tiger lion panda leopard cheetah jaguar cougar wolf fox deer ' +
  'moose elk bison giraffe elephant rhino rhinoceros zebra hippo gorilla monkey chimpanzee koala kangaroo otter ' +
  'squirrel raccoon hedgehog bat seal whale dolphin shark octopus fish coral turtle tortoise snake lizard frog ' +
  'bird eagle hawk falcon owl crane heron duck goose swan robin sparrow pigeon parrot penguin flamingo puffin ' +
  'hummingbird peacock pelican kingfisher insect butterfly moth bee bumblebee dragonfly beetle ladybug ant spider ' +
  'plant flower wildflower orchid rose tulip lily daisy sunflower lavender cactus fern moss mushroom tree pine ' +
  'oak maple birch willow redwood sequoia palm bamboo'
).split(' '))
const modifiers = new Set((
  'red blue black brown golden green white yellow gray grey polar arctic snow giant bald great common wild ' +
  'domestic sea humpback killer bottlenose honey monarch emperor bengal african asian american european flowering'
).split(' '))
const singular = (word: string) => word.replace(/geese$/, 'goose').replace(/wolves$/, 'wolf')
  .replace(/foxes$/, 'fox').replace(/ies$/, 'y').replace(/([^su])s$/, '$1')

/** Extra routing guard for already sanitized automatic topics. Manual search can also use scientific names. */
export function natureTopic(topic: string): boolean {
  if (typeof topic !== 'string' || topic.length > 64 || !/^[a-z]+(?: [a-z]+){0,3}$/i.test(topic)) return false
  const words = singular(topic.toLowerCase()).split(' ')
  if (words.length > 1 && words.at(-1) === 'tree' && /^(?:oak|pine|maple|birch|willow|redwood|sequoia|palm)$/.test(words.at(-2)!)) words.pop()
  return subjects.has(words.pop()!) && words.every(w => modifiers.has(w))
}

// Some familiar names are ambiguous or have no exact taxon. For example, the
// first autocomplete hit for "eagle" is a fern. Search a recognizable species.
const aliases = new Map([
  ['eagle', 'bald eagle'], ['fox', 'red fox'], ['dolphin', 'common bottlenose dolphin'],
  ['whale', 'humpback whale'], ['wildlife', 'animals'], ['panda', 'giant panda'],
  ['flower', 'flowering plants'], ['wildflower', 'flowering plants'], ['tree', 'oak']
])
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const clear = (v: unknown) => Array.isArray(v) && v.length === 0
const label = (v: unknown): string => typeof v === 'string' && v.length <= 160 && !/[<>\p{Cc}\p{Cf}\p{Cs}]/u.test(v)
  ? v.trim().replace(/\s+/g, ' ') : ''

// Across searches, respect https://www.inaturalist.org/pages/api+recommended+practices
// (about one API request per second). Cancellation interrupts queued lookups too.
let nextRequest = 0
async function lookup(path: string, params: Record<string, string>, signal: AbortSignal, read: ReadPhotoJson) {
  for (;;) {
    const wait = nextRequest - performance.now()
    if (wait <= 0) break
    await delay(Math.ceil(wait), undefined, { signal })
  }
  signal.throwIfAborted()
  nextRequest = performance.now() + 1000
  const data = await read(api + path + '?' + new URLSearchParams(params), signal)
  signal.throwIfAborted()
  return record(data) && Array.isArray(data.results) ? data.results.slice(0, Number(params.per_page)).filter(record) : []
}

function license(photo: Record<string, unknown>, observer: string) {
  // Observation licenses are independent of photo licenses. The observer is
  // not necessarily the photographer, so require the image's own BY credit.
  const text = label(photo.attribution)
  if (photo.license_code === 'cc0' && text === 'no rights reserved' && observer) {
    return { author: observer, license: 'CC0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' }
  }
  const match = /^\(c\) (.+), some rights reserved \(CC (BY(?:-NC)?)\)$/.exec(text)
  if (!match || photo.license_code !== 'cc-' + match[2].toLowerCase()) return null
  return {
    author: match[1], license: 'CC ' + match[2] + ' 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/' + match[2].toLowerCase() + '/4.0/'
  }
}

function candidate(photo: unknown, observer: string, title: string, topic: string, group: string): PhotoCandidate | null {
  if (!record(photo) || !positive(photo.id) || photo.hidden !== false || !clear(photo.flags) ||
      !clear(photo.moderator_actions) || !record(photo.original_dimensions)) return null
  const prefix = photos + photo.id + '/'
  const credit = license(photo, observer)
  if (!credit || photo.url !== prefix + 'square.jpg') return null
  const { width, height } = photo.original_dimensions
  if (!positive(width) || !positive(height)) return null
  // iNaturalist medium and large fit within 500px and 1024px squares. The
  // calling service independently verifies the bytes and dimensions on import.
  const original = width <= 2048 && height <= 3840
  const scale = original ? 1 : 1024 / Math.max(width, height)
  const w = Math.round(width * scale), h = Math.round(height * scale)
  if (Math.min(w, h) < 400 || Math.max(w, h) < 800) return null
  return {
    credit: { ...credit, provider: 'iNaturalist', title, source: 'https://www.inaturalist.org/photos/' + photo.id },
    preview: prefix + 'medium.jpg', download: prefix + (original ? 'original.jpg' : 'large.jpg'),
    mime: 'image/jpeg', score: topic ? photoRelevance(topic, title, w, h, group) : 0
  }
}

export async function natureImages(query: string, signal: AbortSignal, readJson: ReadPhotoJson): Promise<PhotoCandidate[]> {
  signal.throwIfAborted()
  if (typeof query !== 'string' || !query.trim() || query.length > 100 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(query)) return []
  query = query.trim()
  const automatic = natureTopic(query)
  const subject = automatic ? singular(query.toLowerCase()).replace(/ tree$/, '') : query
  const q = aliases.get(subject) ?? subject
  const taxa = await lookup('taxa/autocomplete', {
    q, per_page: '8', locale: 'en', fields: 'id,name,preferred_common_name,matched_term,is_active'
  }, signal, readJson)
  const same = (name: unknown) => singular(label(name).toLowerCase()) === singular(q.toLowerCase())
  const active = taxa.filter(t => t.is_active === true && positive(t.id))
  const taxon = active.find(t => same(t.preferred_common_name) || same(t.name)) ?? active.find(t => same(t.matched_term))
  if (!taxon || !positive(taxon.id)) return []
  const group = label(taxon.preferred_common_name) || label(taxon.name)
  // Controlled terms from /v2/controlled_terms. 12:13 means flowers present.
  const blooms = q === 'flowering plants'
  const topic = automatic ? (same(group) ? group : q) : ''
  const observations = await lookup('observations', {
    ...(blooms ? { term_id: '12', term_value_id: '13' } : {}),
    taxon_id: String(taxon.id), photo_license: 'cc0,cc-by,cc-by-nc', photos: 'true', quality_grade: 'research',
    order_by: 'votes', per_page: '16', locale: 'en', fields
  }, signal, readJson)
  const unique = new Map<string, PhotoCandidate>()
  for (const observation of observations) {
    const item = observation.taxon
    if (observation.spam !== false || !clear(observation.flags) || observation.quality_grade !== 'research' ||
        !Array.isArray(observation.photos) || !record(item) || !positive(item.id)) continue
    if (item.id !== taxon.id && !(Array.isArray(item.ancestor_ids) && item.ancestor_ids.includes(taxon.id))) continue
    // Skip specimens marked dead (17:19), and traces such as bones or tracks
    // without an actual organism (22:24). Many sightings have no annotations.
    const annotations = Array.isArray(observation.annotations) ? observation.annotations.filter(record) : []
    const has = (attribute: number, value?: number) => annotations.some(a =>
      a.controlled_attribute_id === attribute && (value === undefined || a.controlled_value_id === value))
    if (has(17, 19) || (has(22) && !has(22, 24)) || (blooms && !has(12, 13))) continue
    const name = label(item.name), common = label(item.preferred_common_name)
    const title = common && name ? common + ' (' + name + ')' : common || name
    if (!title || title.length > 240 || !safePhotoText(title)) continue
    const observer = record(observation.user) ? label(observation.user.login) : ''
    for (const photo of observation.photos.slice(0, 8)) {
      const result = candidate(photo, observer, title, topic, group)
      if (result && !unique.has(result.credit.source)) unique.set(result.credit.source, result)
    }
  }
  return [...unique.values()].sort((a, b) => b.score - a.score).slice(0, 10)
}
