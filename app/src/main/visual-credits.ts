import { constants, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { checkedLocalStat } from './local-files'
import { binDir } from './paths'
import type { ProjectJson, VisualCredit } from '../shared/api'

const CC = 'https://creativecommons.org/'
const NASA_TERMS = 'https://www.nasa.gov/nasa-brand-center/images-and-media/'
const COMMONS = 'https://commons.wikimedia.org/wiki/File:'

// Sidecars live in a user-editable folder. Accept the same provider pages the
// importers create, never arbitrary hosts, redirects or download URLs.
function validSource(provider: string, source: string): boolean {
  if (source.length > 2048 || /[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(source)) return false
  switch (provider) {
    case 'Wikimedia Commons': {
      if (!source.startsWith(COMMONS)) return false
      const file = decodeURIComponent(source.slice(COMMONS.length))
      return !!file && file !== '.' && file !== '..' && !/[\\/%?#<>:\p{Cc}\p{Cf}\p{Cs}]/u.test(file)
    }
    case 'NASA':
      return /^https:\/\/images\.nasa\.gov\/details\/[A-Za-z0-9_-]{1,120}$/.test(source)
    case 'iNaturalist':
      return /^https:\/\/www\.inaturalist\.org\/photos\/[1-9][0-9]*$/.test(source)
    case 'Flickr':
      return /^https:\/\/www\.flickr\.com\/photos\/[A-Za-z0-9_@-]{1,100}\/[0-9]{1,20}\/$/.test(source)
    default:
      return false
  }
}

function validLicense(provider: string, license: string, url: string): boolean {
  if (provider === 'NASA') return url === NASA_TERMS && license === 'NASA Media Usage Guidelines'
  if (license === 'CC0') return url === CC + 'publicdomain/zero/1.0/'
  if (provider === 'Wikimedia Commons') return false
  if (provider === 'iNaturalist' && !['CC BY 4.0', 'CC BY-NC 4.0'].includes(license)) return false
  if (license === 'Public Domain') return url === CC + 'publicdomain/mark/1.0/'
  const match = /^CC (BY(?:-NC)?(?:-SA)?) ([24]\.0)$/.exec(license)
  return !!match && url === CC + 'licenses/' + match[1].toLowerCase() + '/' + match[2] + '/'
}

function label(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1024) return ''
  const text = value.replace(/<[^>]*>/g, ' ').replace(/[<>\p{Cc}\p{Cf}\p{Cs}]/gu, ' ')
    .replace(/\s+/g, ' ').trim()
  if (text.length > 320 || /(?:\/\/|\\\\|\b(?:javascript|data|file|mailto):|\bwww\.)/i.test(text)) return ''
  return text
}

function parseCredit(data: unknown): VisualCredit | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return
  const { provider, title, author, license, source, licenseUrl } = data as Record<string, unknown>
  if (typeof provider !== 'string' || typeof source !== 'string' || !validSource(provider, source)
      || typeof license !== 'string' || typeof licenseUrl !== 'string' || !validLicense(provider, license, licenseUrl)) return
  const name = label(title)
  const creator = label(author)
  if (!name || !creator) return
  return { provider, title: name, author: creator, license, licenseUrl, source }
}

/** Read only the small adjacent record for one direct child of a visual bin. */
export async function readVisualCredit(asset: string): Promise<VisualCredit | undefined> {
  if (typeof asset !== 'string' || asset.length > 300) return
  const parts = /^Library\/(Images|B-roll)\/([^/\\:*?"<>|\p{Cc}\p{Cf}\p{Cs}]+)$/u.exec(asset.replaceAll('\\', '/'))
  if (!parts || parts[2].startsWith('.') || !/\.(?:jpe?g|png|webp|gif|heic|mp4|mov|m4v|mkv|webm|avi|mts)$/i.test(parts[2])) return
  try {
    const dir = binDir(parts[1] === 'Images' ? 'images' : 'broll')
    const path = join(dir, '.' + parts[2] + '.credits.json')
    const before = checkedLocalStat(path, dir)
    if (!before?.isFile() || before.nlink !== 1 || !before.size || before.size > 16 * 1024) return
    // A previously rendered movie can still need attribution after the source
    // image has moved. Reject links and special files even when the record exists.
    const media = checkedLocalStat(join(dir, parts[2]), dir)
    if (media && !media.isFile()) return
    const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.nlink !== 1 || info.dev !== before.dev || info.ino !== before.ino || info.size !== before.size) return
      const bytes = Buffer.alloc(info.size)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      if (bytesRead !== bytes.length) return
      return parseCredit(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
    } finally { await handle.close() }
  } catch {
    // An unreadable, linked or malformed record must not block a local export.
    return
  }
}

/** Preserve first appearance order. Two imports of the same work share a source. */
export async function visualCredits(broll: ProjectJson['broll']): Promise<string | undefined> {
  if (!Array.isArray(broll)) return
  const seen = new Set<string>()
  const sources = new Map<string, VisualCredit>()
  for (const item of broll) {
    if (typeof item?.asset !== 'string') continue
    const asset = item.asset.replaceAll('\\', '/')
    if (seen.has(asset)) continue
    seen.add(asset)
    const credit = await readVisualCredit(asset)
    if (credit && !sources.has(credit.source)) sources.set(credit.source, credit)
  }
  if (!sources.size) return
  const entries = [...sources.values()].map((c, i) => [
    (i + 1) + '. ' + c.title, 'By ' + c.author, c.provider, c.source, c.license, c.licenseUrl
  ].join('\n'))
  return ['Visual credits', ...entries].join('\n\n') + '\n'
}
