// Automatic search has stricter topic, relevance and quality rules than manual browsing.
// It receives an extracted subject only. It never reads a project, account or transcript.
export type StockKind = 'image' | 'video'
export interface StockInfo {
  mime?: string
  url?: string
  thumburl?: string
  width?: number
  height?: number
  size?: number
  duration?: number
  derivatives?: {
    src?: string; type?: string; transcodekey?: string; width?: number; height?: number; bandwidth?: number
  }[]
  extmetadata?: Record<string, { value?: string }>
}

const blocked = new Set((
  'i me my mine we our ours you your yours he she his hers her him us their they them mr mrs ms dr prof ' +
  'name surname firstname lastname username family friend husband wife boyfriend girlfriend son daughter mother father ' +
  'contact address home street road avenue boulevard drive apt apartment suite zip postcode postal location gps ' +
  'account email gmail mail phone telephone mobile whatsapp text number password passcode secret private confidential ' +
  'identity passport license ssn iban pin token code login api key keys credential credentials passphrase signature wallet tax salary balance ' +
  'payment bank credit debit insurance health diagnosis illness disease therapy medication prescription patient ' +
  'mental anxiety depression pregnant pregnancy cancer hiv diabetes disability medical hospital religion politics ' +
  'sexual sexuality gender race ethnicity school student child children kid kids personal ' +
  'http https www com org app net dot slash at file folder site url link html pdf jpg jpeg webm ' +
  'first second third zero one two three four five six seven eight nine ten hundred thousand million ' +
  'john jane doe smith alice bob jones david mary james michael robert jennifer emily johnson ' +
  'the and but or not to of this that is are was were from then just about some very like really'
).split(' '))

// Commons may return unrelated or sensitive media even for ordinary topics. Reject suspicious
// labels before fetching any media. This is a metadata filter, not an image classifier.
const unsafe = /\b(?:nsfw|adult|porn\w*|nude\w*|nudity|naked|sex\w*|erotic\w*|fetish\w*|genital\w*|vagina\w*|penis\w*|breast\w*|masturb\w*|ejaculat\w*|semen|orgasm\w*|anal|xxx|lingerie|topless|underwear|gore|bloody|corpse\w*|autopsy|surgery|injuries|suicide|murder\w*|violence|war|weapon\w*|gun\w*|drugs?|cocaine|heroin|desnudo\w*|desnuda\w*|nackt\w*|nudite)\b/i
const words = (text: string) => text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []

/** Fail closed on paths, structured data, contact details, long text and sensitive phrases.
 * The caller must also avoid generating names or private terms. Text filters cannot infer intent. */
export function stockTopic(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64 || /[\p{Cc}\p{Cf}]/u.test(input)) return null
  const text = input.normalize('NFKC').trim().replace(/ +/g, ' ')
  if (!/^\p{L}[\p{L}\p{M}]{0,21}(?: \p{L}[\p{L}\p{M}]{0,21}){0,3}$/u.test(text)) return null
  if (text.length < 3 || /\p{L}\p{Lu}/u.test(text) || /\p{Lu}\p{Ll}+ \p{Lu}/u.test(text)) return null
  const normalized = words(text)
  // Standalone scene descriptions cannot include a street address.
  if (/^(street|road)$/i.test(text)) return text.toLowerCase()
  if (!normalized.length || normalized.some(w => w.length === 1 || blocked.has(w)) || unsafe.test(normalized.join(' '))) return null
  return text.toLowerCase()
}

export const VIDEO_LIMIT = 24 * 1024 * 1024
const isPositive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0

export function qualitySize(width: unknown, height: unknown): boolean {
  if (!isPositive(width) || !isPositive(height) || !Number.isInteger(width) || !Number.isInteger(height)) return false
  const short = Math.min(width, height), long = Math.max(width, height)
  return short >= 720 && long >= 960 && long / short <= 2.15
}

/** A 1024px Flickr or iNaturalist photo can also fit a small picture card. */
export function photoSize(width: number, height: number): boolean {
  if (qualitySize(width, height)) return true
  const short = Math.min(width, height), long = Math.max(width, height)
  return Number.isInteger(width) && Number.isInteger(height) && short >= 576 && long >= 1024 && long <= short * 2
}

export function relevance(topic: string, title: string, info: StockInfo): number {
  if (!qualitySize(info.width, info.height) || !isPositive(info.size) || !Number.isSafeInteger(info.size)) return 0
  const description = info.extmetadata?.ImageDescription?.value
  return photoRelevance(topic, title, info.width ?? 0, info.height ?? 0, typeof description === 'string' ? description : '')
}

export const safePhotoText = (text: string) => !unsafe.test(words(text).join(' '))

// Prefer titles that begin with the actual topic. Providers without a file size in
// their catalog still enforce the download byte limit while streaming the photo.
export function photoRelevance(topic: string, title: string, width: number, height: number, description = ''): number {
  if (!photoSize(width, height)) return 0
  const caption = description.slice(0, 4096).replace(/<[^>]*>/g, ' ')
  const labels = words(title)
  const subject = labels.join(' ')
  const detail = words(caption).join(' ')
  if (!subject || unsafe.test(subject + ' ' + detail) ||
      /\b(?:logo|diagram|screenshot|chart|texture|poster|map|illustration|fractal|emblem|flag|symbol|icon|animation|advertisement|collage|stamp|painting|drawing|credits|typography)\b/.test(subject)) return 0
  const phrase = words(topic).join(' ')
  const names = [phrase]
  if (/^[a-z]{4,}$/.test(phrase)) {
    if (/[^su]s$/.test(phrase)) names.push(phrase.slice(0, -1))
    else if (!phrase.endsWith('s')) names.push(phrase + 's')
  }
  if (phrase.includes(' ')) names.push(phrase.replaceAll(' ', ''))
  if (phrase === 'mountain') names.push('mount', 'mt')
  if (phrase === 'bread') names.push('loaf', 'pita', 'pitas')
  if (phrase === 'coffee') names.push('coffeebeans')
  const position = (text: string) => names.map(n => (' ' + text + ' ').indexOf(' ' + n + ' ')).filter(i => i >= 0)
  const titlePos = Math.min(...position(subject))
  const detailPos = Math.min(...position(detail.slice(0, 160)))
  if (titlePos > 48 && detailPos > 48) return 0
  const direct = titlePos === 0 ? 90 : titlePos <= 24 ? 72 : titlePos <= 48 ? 55 : 30
  return direct + (detailPos < 60 ? 12 : 0) + (width >= 1920 ? 10 : 0)
    + (height >= width ? 6 : 0) - Math.min(24, labels.length)
}

/** Allow only a Commons WebM original or the same file's bounded VP9 derivative.
 * Remove any URL parameters and reconstruct the path from validated components. */
function webmPath(raw: unknown, file: string, variant?: string): string | null {
  if (typeof raw !== 'string' || raw.length > 3000 || /[\\#\p{Cc}\p{Cf}]/u.test(raw)) return null
  const url = raw.split('?')[0]
  const host = 'https://upload.wikimedia.org/wikipedia/commons/'
  const prefix = host + (variant ? 'transcoded/' : '')
  if (!url.startsWith(prefix)) return null
  const path = /^([a-f0-9])\/(\1[a-f0-9])\/([^/]+)(?:\/([^/]+))?$/.exec(url.slice(prefix.length))
  if (!path || Boolean(path[4]) !== Boolean(variant)) return null
  try {
    if (decodeURIComponent(path[3]) !== file || (variant && decodeURIComponent(path[4]) !== file + '.' + variant)) return null
    if (new URL(url).href !== url) return null
    return url
  } catch { return null }
}

export function videoDownload(info: StockInfo, file: string): string | null {
  const webm = info.mime === 'video/webm' && /\.webm$/i.test(file)
  const ogg = (info.mime === 'application/ogg' || info.mime === 'video/ogg') && /\.og[gv]$/i.test(file)
  if ((!webm && !ogg) || !isPositive(info.duration) || info.duration < 2 || info.duration > 90) return null
  if (webm && info.size! <= VIDEO_LIMIT && info.width! * info.height! <= 4096 * 2160 && Math.max(info.width!, info.height!) <= 4096) {
    const original = webmPath(info.url, file)
    if (original) return original
  }
  if (!Array.isArray(info.derivatives)) return null
  for (const d of info.derivatives.slice(0, 12)) {
    if (!d || typeof d.transcodekey !== 'string' || !/^(?:720|1080)p\.vp9\.webm$/.test(d.transcodekey) ||
        typeof d.type !== 'string' || !d.type.startsWith('video/webm; codecs="vp9') || !qualitySize(d.width, d.height) ||
        !isPositive(d.bandwidth) || d.bandwidth * info.duration / 8 > VIDEO_LIMIT) continue
    const url = webmPath(d.src, file, d.transcodekey)
    if (url) return url
  }
  return null
}
