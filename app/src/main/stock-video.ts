// Only validated Commons bytes reach this boundary. Neither native program
// receives a URL or path. FFmpeg can read stdin and write stdout, nothing else.
import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { ffmpegPath, ffprobePath } from './paths'

const inputLimit = 24 * 1024 * 1024
const outputLimit = 10 * 1024 * 1024
const maxPixels = 4096 * 2160
const invalid = () => new Error('This clip could not be prepared safely.')

// Matroska and WebM share a demuxer. Require an actual WebM EBML header,
// including a single DocType and a following Segment, before probing bytes.
function webm(data: Buffer): boolean {
  if (data.length < 16 || data.readUInt32BE() !== 0x1a45dfa3) return false
  let pos = 4
  const integer = (id: boolean): number => {
    // EBML encodes the byte width with a leading one. IDs retain this bit,
    // sizes discard it. Some Commons transcodes pad even small sizes to 8 bytes.
    const length = Math.clz32(data[pos]) - 23
    if (length > (id ? 4 : 8) || pos + length > data.length) throw invalid()
    let value = data[pos++] & (id ? 0xff : 0xff >> length)
    if (!id && length === 1 && value === 127) throw invalid() // unknown header size
    for (let i = 1; i < length; i++) {
      value = value * 256 + data[pos++]
      if (!id && value > 1024) throw invalid() // cap before any unsafe integer arithmetic
    }
    return value
  }
  const size = integer(false)
  const end = pos + size
  if (end + 4 > data.length || data.readUInt32BE(end) !== 0x18538067) return false
  let found = false
  while (pos < end) {
    const id = integer(true)
    const length = integer(false)
    if (pos + length > end) return false
    if (id === 0x4282) {
      if (found || length !== 4 || data.readUInt32BE(pos) !== 0x7765626d) return false
      found = true
    }
    pos += length
  }
  return found
}

// Serialize CPU-intensive work. A second automatic search can wait for the
// current conversion, but a burst cannot retain an unbounded queue of videos.
let active = false
let waiting: (() => void) | undefined
async function acquire(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  if (!active) { active = true; return }
  if (waiting) throw Error('Clip conversion is busy.')
  await new Promise<void>((resolve, reject) => {
    const stop = () => { waiting = undefined; reject(signal.reason) }
    waiting = () => {
      waiting = undefined
      signal.removeEventListener('abort', stop)
      resolve()
    }
    signal.addEventListener('abort', stop, { once: true })
  })
}

function pipe(exe: string, args: string[], input: Buffer, limit: number, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted()
  if (!isAbsolute(exe)) throw invalid()
  const env: NodeJS.ProcessEnv = { LANG: 'C', LC_ALL: 'C' }
  if (process.platform === 'win32') {
    env.SystemRoot = process.env.SystemRoot
    env.WINDIR = process.env.WINDIR
  }
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    })
    const chunks: Buffer[] = []
    let size = 0
    let failed = false
    const stop = () => {
      failed = true
      if (child.pid) child.kill('SIGKILL')
    }
    signal.addEventListener('abort', stop, { once: true })
    // The probe or the 8-second trim can finish before stdin is exhausted.
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') stop()
    })
    child.on('error', () => { failed = true })
    child.stdout.on('error', stop)
    child.stdout.on('data', (chunk: Buffer) => {
      if (failed) return
      size += chunk.length
      if (size > limit) { stop(); return }
      chunks.push(chunk)
    })
    // Wait for the process and pipes to close before allowing the next job.
    child.on('close', code => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) reject(signal.reason)
      else if (failed || code !== 0 || !size) reject(invalid())
      else resolve(Buffer.concat(chunks, size))
    })
    child.stdin.end(input)
  })
}

const bounds = [
  '-v', 'error', '-max_alloc', String(64 * 1024 * 1024), '-threads', '2',
  '-max_pixels', String(maxPixels), '-max_streams', '2', '-analyzeduration', '1000000',
  '-probesize', '1048576', '-protocol_whitelist', 'pipe'
]
const source = [
  ...bounds, '-format_whitelist', 'matroska,webm', '-codec_whitelist', 'vp8,vp9,opus,vorbis',
  '-f', 'matroska', '-i', 'pipe:0'
]
const encoded = [
  ...bounds, '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2', '-codec_whitelist', 'h264',
  '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', 'pipe:0', '-count_packets'
]

interface Stream {
  codec_type: string
  codec_name: string
  width: number
  height: number
  nb_read_packets?: string
  duration?: string
}

async function verify(bytes: Buffer, output: boolean, signal: AbortSignal): Promise<void> {
  const raw = await pipe(ffprobePath(), [
    ...(output ? encoded : source), '-show_entries', 'stream=codec_type,codec_name,width,height,nb_read_packets,duration',
    '-of', 'json'
  ], bytes, 16 * 1024, signal)
  const streams: Stream[] = JSON.parse(raw.toString('utf8')).streams
  if (!Array.isArray(streams) || streams.length > (output ? 1 : 2)) throw invalid()
  const video = streams.filter(s => s.codec_type === 'video')
  if (video.length !== 1) throw invalid()
  const { codec_name, width, height, nb_read_packets } = video[0]
  const side = output ? 1280 : 4096
  if (![width, height].every(n => Number.isInteger(n) && n >= 16 && n <= side) ||
      width * height > maxPixels || Math.max(width, height) > 16 * Math.min(width, height)) throw invalid()
  if (output) {
    const frames = Number(nb_read_packets)
    const seconds = Number(video[0].duration)
    if (codec_name !== 'h264' || !Number.isInteger(frames) || frames < 8 || frames > 240 ||
        !Number.isFinite(seconds) || Math.abs(seconds - frames / 30) > 0.001) throw invalid()
  } else if (!['vp8', 'vp9'].includes(codec_name) ||
      streams.some(s => s !== video[0] && (s.codec_type !== 'audio' || !['opus', 'vorbis'].includes(s.codec_name)))) {
    throw invalid()
  }
}

export async function sanitizeStockVideo(input: Uint8Array, options: { signal?: AbortSignal } = {}): Promise<Buffer> {
  if (!(input instanceof Uint8Array) || !input.byteLength || input.byteLength > inputLimit) throw invalid()
  const deadline = AbortSignal.timeout(20_000)
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline
  await acquire(signal)
  try {
    signal.throwIfAborted()
    if (input.byteLength > inputLimit) throw invalid() // a queued typed array can grow
    const bytes = Buffer.from(input)
    if (!webm(bytes)) throw invalid()
    await verify(bytes, false, signal)
    const clean = await pipe(ffmpegPath(), [
      '-nostdin', '-xerror', '-abort_on', 'empty_output', '-filter_threads', '1', '-t', '8', ...source,
      '-map', '0:V:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-map_metadata:s:v:0', '-1',
      '-map_chapters', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-a53cc', '0',
      '-vf', "setpts=PTS-STARTPTS,fps=30,scale=w='min(iw,1280)':h='min(ih,1280)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=yuv420p,sidedata=mode=delete",
      '-t', '8', '-frames:v', '240', '-threads', '2', '-c:v', 'libx264', '-preset', 'veryfast',
      '-crf', '21', '-g', '30', '-bf', '0', '-maxrate', '6000k', '-bufsize', '6000k',
      // One bounded fragment gives even non-seekable readers the full duration.
      '-movflags', '+frag_custom+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'
    ], bytes, outputLimit, signal)
    await verify(clean, true, signal)
    return clean
  } finally {
    if (waiting) waiting()
    else active = false
  }
}
