// Only explicit desktop searches and imports can start the isolated helper.
// The renderer receives short-lived selection tokens, never stream URLs.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { LibraryFile, SongResult } from '../shared/api'
import { binDir, libraryDir, reelEditorRoot, which } from './paths'
import { mediaUrl } from './media-url'
import { killTree } from './proctree'

interface Options {
  python: () => string
  deno: () => string
  ffmpeg: () => string
  engineDir: () => string
  progress: (event: { message: string; pct: number }) => void
  openExternal: (url: string) => Promise<void>
}

type Search = { op: 'search'; query: string } | { op: 'lookup'; videoId: string }
type Task = Search | { op: 'import'; videoId: string; duration: number }
type Selection = Omit<SongResult, 'id'> & { videoId: string }
type RecordValue = Record<string, unknown>
const idPattern = /^[A-Za-z0-9_-]{11}$/
const maxDuration = 15 * 60
const maxSize = 32 * 1024 * 1024
const maxResults = 10
const cacheMs = 30 * 60 * 1000
const watch = (id: string) => 'https://www.youtube.com/watch?v=' + id
const problem = (code: string, userMessage: string) => ({ code, userMessage })
const cancelled = () => problem('CANCELLED', 'Stopped.')
const invalid = () => problem('MUSIC_QUERY', 'Enter a song or artist name, or a link to one public YouTube video.')
const expired = () => problem('MUSIC_EXPIRED', 'Search again to choose a track.')
const unavailable = () => problem('MUSIC_UNAVAILABLE', 'YouTube did not return usable results. Try again later or add a local audio file.')
const saveFailed = () => problem('MUSIC_SAVE', 'Could not save the track. Check your Music folder and available disk space.')
const asObject = (value: unknown): RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {}

function helperError(reason: unknown) {
  switch (reason) {
    case 'INVALID': return invalid()
    case 'MISSING': return problem('MUSIC_MISSING', 'The music search tool is missing. Reinstall Reel Editor or add a local audio file.')
    case 'NETWORK': return problem('MUSIC_NETWORK', 'Could not reach YouTube. Check your connection or add a local audio file.')
    case 'RESTRICTED': return problem('MUSIC_RESTRICTED', 'YouTube did not allow this request. Try a public song under 15 minutes or add a local audio file.')
    case 'NO_AUDIO': return problem('MUSIC_NO_AUDIO', 'YouTube did not offer a compatible, public audio stream. Try another version or add a local audio file.')
    case 'SIZE': return problem('MUSIC_SIZE', 'This track is too large. Choose a shorter song or add a local audio file.')
    case 'CHANGED': return expired()
    case 'INCOMPLETE': return problem('MUSIC_INCOMPLETE', 'The audio transfer was incomplete. Try again or add a local audio file.')
    default: return unavailable()
  }
}

function parseSearch(input: string): Search | null {
  if (typeof input !== 'string' || !input.trim()) return null
  if (input.length > 512 || /[\p{Cc}\p{Cf}\p{Cs}\\]/u.test(input)) throw invalid()
  const text = input.normalize('NFKC').trim().replace(/\s+/g, ' ')
  // Strip sharing tokens and timestamps locally. Never forward a renderer URL,
  // playlist, arbitrary query string, userinfo or another site's host.
  if (/^(?:https?:\/\/|(?:www\.|music\.|m\.)?youtube\.com\/|youtu\.be\/)/i.test(text)) {
    let url: URL
    try { url = new URL(/^https?:/i.test(text) ? text : 'https://' + text) }
    catch { throw invalid() }
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || /^https:\/\/\//i.test(text) ||
        /[\s\\%@]|\/\.\.?\//.test(text)) throw invalid()
    let id: string | undefined
    if (url.hostname === 'youtu.be') id = /^\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1]
    else if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname)) {
      if (url.pathname === '/watch' && url.searchParams.getAll('v').length === 1) id = url.searchParams.get('v')!
      else id = /^\/shorts\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1]
    }
    if (!id || !idPattern.test(id)) throw invalid()
    for (const [key, value] of url.searchParams) {
      if (key === 'v' && url.pathname === '/watch') continue
      if (!['si', 't', 'start', 'feature'].includes(key) || !/^[\w-]{1,128}$/.test(value)) throw invalid()
    }
    return { op: 'lookup', videoId: id }
  }
  if (text.length > 160 || !/[\p{L}\p{N}]/u.test(text) || /^(?:--|[~./]|[a-z][\w+.-]*:\S)/i.test(text) ||
      /:\/\/|\\|(?:^|\s)(?:www\.|(?:[\w-]+\.)+[a-z]{2,}(?:[/?#]|$)|[~.]?\/\w)/i.test(text)) throw invalid()
  return { op: 'search', query: text }
}

function label(value: unknown, limit = 160): string {
  if (typeof value !== 'string') return ''
  return [...value.slice(0, 512).normalize('NFKC').replace(/[<>\p{Cc}\p{Cf}\p{Cs}]/gu, ' ')
    .replace(/\s+/g, ' ').trim()].slice(0, limit).join('')
}

function words(text: string): string[] {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []
}

function rank(items: unknown, task: Search): Selection[] {
  if (!Array.isArray(items)) throw unavailable()
  const query = task.op === 'search' ? task.query : ''
  const tokens = words(query)
  const filtered = tokens.filter(w => !/^(?:official|audio|music|video|song|lyrics?|topic|hd|hq|feat|ft)$/.test(w))
  const wanted = [...new Set(filtered.length ? filtered : tokens)]
  const candidates = new Map<string, { item: Selection; score: number }>()
  for (const [index, raw] of items.slice(0, 24).entries()) {
    const row = asObject(raw)
    const { videoId, duration } = row
    const title = label(row.title), channel = label(row.channel, 100)
    if (typeof videoId !== 'string' || !idPattern.test(videoId) || !title ||
        typeof duration !== 'number' || !(duration > 0 && duration <= maxDuration) ||
        row.is_live || row.was_live || row.has_drm || (row.live_status && row.live_status !== 'not_live') ||
        (row.availability && row.availability !== 'public')) continue
    if (task.op === 'lookup' && videoId !== task.videoId) continue
    const topic = /\s[-–—]\s*topic$/i.test(channel)
    const artist = label(row.artist, 100) || channel.replace(/\s[-–—]\s*topic$/i, '') || 'Unknown channel'
    const normalized = words(title).join(' ')
    if (/\b(?:listen live|livestream|live stream|live now|24 7 (?:radio|live|stream)|upcoming premiere)\b/.test(normalized)) continue
    const musicVideo = /\b(?:music video|official video|video oficial|official mv|mv official)\b/.test(normalized)
    const official = /\b(?:official audio|audio official|audio oficial|official song audio)\b/.test(normalized)
    const audio = official || /[[(]\s*(?:full\s+)?audio\s*[\])]/i.test(title)
    const kind: SongResult['kind'] = musicVideo ? 'video' : topic ? 'topic' : audio ? 'audio' : 'other'
    const all = words(title + ' ' + artist + ' ' + channel.replace(/vevo$/i, ''))
    const have = new Set(all)
    const compact = all.join('')
    const hits = wanted.filter(w => have.has(w) || (w.length >= 4 && compact.includes(w)) ||
      (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(w) && compact.includes(w))).length
    const coverage = wanted.length ? hits / wanted.length : 1
    if (task.op === 'search') {
      if (coverage < 0.66 || duration < 15) continue
      // Skip common alternate recordings unless the listener asked for one.
      const alternate = /\b(?:karaoke|tutorial|reaction|nightcore|cover|remix|slowed|sped up|full album|live performance)\b/.exec(normalized)
      if (alternate && !tokens.join(' ').includes(alternate[0])) continue
    }
    // An artist/title match matters more than a self-described "official"
    // upload. Topic and audio labels describe the channel/title, not a license.
    const score = coverage * 200 + (musicVideo ? -26 : topic ? 48 : official ? 40 : audio ? 20 : 0)
      + (row.verified === true ? 5 : 0) - index / 10
    const item = { videoId, title, artist, duration, kind, source: watch(videoId) }
    if ((candidates.get(videoId)?.score ?? -Infinity) < score) candidates.set(videoId, { item, score })
  }
  return [...candidates.values()].sort((a, b) => b.score - a.score).slice(0, maxResults).map(c => c.item)
}

function environment(cwd: string, deno = ''): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {
    TMPDIR: cwd, TMP: cwd, TEMP: cwd, HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd,
    XDG_CONFIG_HOME: cwd, XDG_CACHE_HOME: cwd, DENO_DIR: join(cwd, 'deno'),
    DENO_NO_UPDATE_CHECK: '1', DENO_NO_PROMPT: '1', YTDLP_NO_PLUGINS: '1',
    DO_NOT_TRACK: '1', NO_COLOR: '1', LANG: 'C.UTF-8'
  }
  if (isAbsolute(deno)) base.REEL_DENO = deno
  if (process.platform === 'win32') {
    base.SystemRoot = process.env.SystemRoot
    base.WINDIR = process.env.WINDIR
  }
  return base
}

function check(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled()
}

interface Program {
  executable: string
  args: string[]
  input?: Task
  deno?: string
  duration?: number
  timeout: number
  progress: Options['progress']
}

// No shell, no user text in argv, no inherited credentials. Drain only a
// bounded protocol stream. Do not echo tool errors, signed URLs or file paths.
function execute(program: Program, cwd: string, signal: AbortSignal): Promise<string> {
  check(signal)
  const exe = isAbsolute(program.executable) ? program.executable : which(program.executable)
  if (!exe) throw helperError('MISSING')
  return new Promise<string>((resolve, reject) => {
    const child = spawn(exe, program.args, {
      cwd, env: environment(cwd, program.deno), windowsHide: true, detached: process.platform !== 'win32',
      shell: false, stdio: ['pipe', 'pipe', 'ignore']
    })
    let output = '', buffer = '', stopped = false
    const finish = (error?: ReturnType<typeof problem>, terminate = false) => {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      // Wait for the process group before removing its working directory.
      if (terminate && child.pid) void killTree(child.pid).then(() => reject(error))
      else if (error) reject(error)
      else resolve(output)
    }
    const abort = () => finish(cancelled(), true)
    const timer = setTimeout(() => finish(problem('MUSIC_TIMEOUT',
      'This took too long. Try again or add a local audio file.'), true), program.timeout)
    signal.addEventListener('abort', abort, { once: true })
    child.on('error', () => finish(helperError('MISSING')))
    child.stdin.on('error', () => { /* An early tool exit is handled by close. */ })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (stopped) return
      if (output.length + chunk.length > 128 * 1024) { finish(unavailable(), true); return }
      output += chunk
      if (program.input && program.input.op !== 'import') return
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        if (program.duration) {
          const elapsed = /^out_time_us=(\d+)\r?$/.exec(line)
          if (elapsed) program.progress({
            message: 'Preparing the music track…',
            pct: 80 + Math.min(14, Math.floor(14 * Number(elapsed[1]) / 1e6 / program.duration))
          })
          continue
        }
        try {
          const pct = JSON.parse(line).progress
          if (Number.isInteger(pct) && pct >= 15 && pct <= 75) program.progress({ message: 'Downloading audio…', pct })
        } catch { /* Only the final JSON result is required. */ }
      }
    })
    child.on('close', code => {
      if (code === 0) finish()
      else finish(program.input ? unavailable() : problem('MUSIC_CONVERT',
        'Could not convert this audio. Try another version or add a local audio file.'))
    })
    child.stdin.end(program.input ? JSON.stringify(program.input) : '')
  })
}

async function request(options: Options, task: Task, cwd: string, signal: AbortSignal): Promise<RecordValue> {
  const importing = task.op === 'import'
  const output = await execute({
    executable: options.python(),
    args: ['-I', '-B', '-X', 'utf8', '-u', join(options.engineDir(), 'reelengine', 'youtube_music.py')],
    input: task, deno: importing ? options.deno() : '', timeout: importing ? 120_000 : 30_000,
    progress: options.progress
  }, cwd, signal)
  let reply: RecordValue
  try { reply = asObject(JSON.parse(output.trim().split('\n').at(-1)!)) }
  catch { throw unavailable() }
  if (reply.error) throw helperError(reply.error)
  return asObject(reply.result)
}

async function normalize(options: Options, entry: Selection, cwd: string, signal: AbortSignal): Promise<Buffer> {
  const result = await request(options, { op: 'import', videoId: entry.videoId, duration: entry.duration }, cwd, signal)
  check(signal)
  const { ext, size, duration } = result
  if (result.videoId !== entry.videoId || (ext !== 'webm' && ext !== 'm4a') ||
      typeof size !== 'number' || !(size > 0 && size <= maxSize) ||
      typeof duration !== 'number' || !(duration > 0 && duration <= maxDuration) ||
      Math.abs(entry.duration - duration) > 3) throw unavailable()
  const input = 'source.' + ext
  const source = await fs.lstat(join(cwd, input)).catch(() => null)
  if (!source?.isFile() || source.nlink !== 1 || source.size !== size) throw helperError('INCOMPLETE')
  options.progress({ message: 'Preparing the music track…', pct: 80 })
  const stats = await execute({
    executable: options.ffmpeg(), duration, timeout: 120_000, progress: options.progress,
    args: [
      '-nostdin', '-hide_banner', '-v', 'error', '-xerror', '-n', '-progress', 'pipe:1',
      '-protocol_whitelist', 'file', '-threads', '1',
      ...(ext === 'm4a' ? ['-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0'] : ['-f', 'matroska']),
      '-i', input, '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-map_metadata', '-1', '-map_metadata:s:a:0', '-1', '-map_chapters', '-1',
      '-fflags', '+bitexact', '-flags:a', '+bitexact', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k',
      '-t', String(maxDuration), '-fs', String(maxSize), '-f', 'ipod', 'track.m4a'
    ]
  }, cwd, signal)
  check(signal)
  const seconds = Number([...stats.matchAll(/^out_time_us=(\d+)\r?$/gm)].at(-1)?.[1]) / 1e6
  const path = join(cwd, 'track.m4a')
  const output = await fs.lstat(path).catch(() => null)
  if (!output?.isFile() || output.nlink !== 1 || !output.size || output.size >= maxSize ||
      !Number.isFinite(seconds) || Math.abs(seconds - duration) > 3 || !/^progress=end\r?$/m.test(stats)) {
    throw helperError('INCOMPLETE')
  }
  return fs.readFile(path)
}

async function save(entry: Selection, data: Buffer, signal: AbortSignal): Promise<LibraryFile> {
  const root = reelEditorRoot()
  const dir = binDir('music')
  if (/^[\\/]{2}/.test(root)) throw saveFailed()
  await fs.mkdir(root, { recursive: true })
  if (!(await fs.lstat(root)).isDirectory()) throw saveFailed()
  for (const folder of [libraryDir(), dir]) {
    try { await fs.mkdir(folder) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    if (!(await fs.lstat(folder)).isDirectory()) throw saveFailed()
  }
  const { artist, title, source, kind, duration } = entry
  const provenance = { provider: 'YouTube', source, artist, title, kind, duration, license: 'unknown' }
  const display = title.toLowerCase().includes(artist.toLowerCase()) ? title : artist + ' - ' + title
  const clean = display.replace(/[^\p{L}\p{M}\p{N} -]+/gu, ' ').replace(/\s+/g, ' ').trim()
  const stem = 'YouTube ' + ([...clean].slice(0, 53).join('').trim() || entry.videoId)
  for (let i = 1; i <= 1000; i++) {
    check(signal)
    const name = stem + (i === 1 ? '' : ' (' + i + ')') + '.m4a'
    const path = join(dir, name)
    const sidecar = join(dir, '.' + name + '.credits.json')
    let file: fs.FileHandle | undefined
    let credits: fs.FileHandle | undefined
    let done = false
    try {
      file = await fs.open(path, 'wx', 0o600)
      credits = await fs.open(sidecar, 'wx', 0o600)
      await credits.writeFile(JSON.stringify(provenance, null, 2) + '\n')
      check(signal)
      await file.writeFile(data)
      const stat = await file.stat()
      check(signal)
      done = true
      return { name, path, size: stat.size, url: mediaUrl(path, stat.mtimeMs), modifiedAt: stat.mtime.toISOString() }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    } finally {
      await Promise.all([file?.close(), credits?.close()])
      if (!done) {
        if (file) await fs.unlink(path).catch(() => {})
        if (credits) await fs.unlink(sidecar).catch(() => {})
      }
    }
  }
  throw saveFailed()
}

export function createMusicSearch(options: Options) {
  const results = new Map<string, Selection>()
  let expires = 0
  let active: AbortController | undefined

  const lookup = (id: string): Selection => {
    if (Date.now() >= expires) results.clear()
    const entry = results.get(id)
    if (!entry) throw expired()
    return entry
  }
  const busy = () => {
    if (active) throw problem('MUSIC_BUSY', 'Wait for the current music request to finish or cancel it first.')
  }

  async function run<T>(fn: (cwd: string, signal: AbortSignal) => Promise<T>): Promise<T> {
    busy()
    const control = new AbortController()
    active = control
    let cwd: string | undefined
    try {
      cwd = await fs.mkdtemp(join(tmpdir(), 'reel-music-'))
      check(control.signal)
      return await fn(cwd, control.signal)
    } catch (error) {
      check(control.signal)
      const detail = asObject(error)
      if (typeof detail.userMessage === 'string' && typeof detail.code === 'string') throw error
      throw saveFailed()
    } finally {
      if (cwd) await fs.rm(cwd, { recursive: true, force: true, maxRetries: 4 }).catch(() => {})
      if (active === control) active = undefined
    }
  }

  return {
    async search(input: string): Promise<SongResult[]> {
      busy()
      results.clear()
      const task = parseSearch(input)
      if (!task) return []
      return run(async (cwd, signal) => {
        options.progress({ message: 'Searching YouTube…', pct: 0 })
        const reply = await request(options, task, cwd, signal)
        check(signal)
        const ranked = rank(reply.items, task)
        expires = Date.now() + cacheMs
        return ranked.map(entry => {
          const id = randomUUID()
          results.set(id, entry)
          const { title, artist, kind, duration, source } = entry
          return { id, title, artist, kind, duration, source }
        })
      })
    },
    async openSource(id: string): Promise<void> {
      const entry = lookup(id)
      try { await options.openExternal(entry.source) }
      catch { throw problem('MUSIC_OPEN', 'Your browser could not open the YouTube page.') }
    },
    async importTrack(id: string): Promise<LibraryFile> {
      const entry = lookup(id)
      return run(async (cwd, signal) => {
        options.progress({ message: 'Checking the selected track…', pct: 5 })
        const data = await normalize(options, entry, cwd, signal)
        check(signal)
        options.progress({ message: 'Saving to Music…', pct: 95 })
        const file = await save(entry, data, signal)
        options.progress({ message: 'Saved to Music.', pct: 100 })
        return file
      })
    },
    cancel(): void {
      active?.abort()
    }
  }
}
