import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { beforeAll, expect, it } from 'vitest'
import { sanitizeStockVideo } from '../src/main/stock-video'
import { ffprobePath } from '../src/main/paths'
import { setupPaths } from './helpers'

// Only fixtures need a WebM encoder. The shipped FFmpeg has native VP8/VP9 decoders.
const encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' })
const hasWebm = /\blibvpx-vp9\b/.test(encoders) && /\blibopus\b/.test(encoders)
const hasVp8 = /\blibvpx\s/.test(encoders)
beforeAll(() => setupPaths(tmpdir()))

function makeClip(codec: 'libvpx' | 'libvpx-vp9', seconds: number, width = 320, height = 180) {
  return execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=' + width + 'x' + height + ':r=15:d=' + seconds,
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=' + seconds, '-threads', '2',
    '-deadline', 'realtime', '-cpu-used', '7', '-c:v', codec, '-c:a', 'libopus', '-b:v', '300k',
    '-metadata', 'title=SourceLocation', '-metadata:s:v:0', 'title=OriginalTitle',
    '-metadata:s:v:0', 'language=fra', '-f', 'webm', 'pipe:1'
  ], { maxBuffer: 4 * 1024 * 1024 })
}

function inspect(data: Buffer) {
  return JSON.parse(execFileSync(ffprobePath(), [
    '-v', 'error', '-protocol_whitelist', 'pipe', '-f', 'mov', '-i', 'pipe:0',
    '-count_packets', '-show_streams', '-show_chapters', '-show_format', '-of', 'json'
  ], { input: data, encoding: 'utf8' }))
}

it('rejects manifests, external references, arbitrary EBML and oversized input before decoding', async () => {
  for (const bytes of [
    Buffer.from('#EXTM3U\nhttp://example.invalid/audio.ts'),
    Buffer.from('ffconcat version 1.0\nfile /etc/hosts'),
    Buffer.from('<?xml version="1.0"?><MPD/>'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.from('1a45dfa38c4282886d6174726f736b6118538067', 'hex'),
    Buffer.alloc(24 * 1024 * 1024 + 1)
  ]) await expect(sanitizeStockVideo(bytes)).rejects.toThrow()
})

it.skipIf(!hasWebm)('converts a VP9 clip to an 8-second muted MP4 and discards all source metadata', async () => {
  const source = makeClip('libvpx-vp9', 9.2)
  const clean = await sanitizeStockVideo(source)
  expect(clean.length).toBeLessThanOrEqual(10 * 1024 * 1024)
  expect(clean.subarray(4, 8).toString()).toBe('ftyp')
  const info = inspect(clean)
  expect(info.streams).toHaveLength(1)
  expect(info.streams[0]).toMatchObject({
    codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 320, height: 180,
    nb_read_packets: '240', sample_aspect_ratio: '1:1'
  })
  expect(Number(info.format.duration)).toBeCloseTo(8, 2)
  expect(info.chapters).toEqual([])
  expect(JSON.stringify(info)).not.toMatch(/SourceLocation|OriginalTitle|"fra"/)
})

it.skipIf(!hasWebm || !hasVp8)('fits portrait VP8 video within 1280 pixels without extending a short clip', async () => {
  const clean = await sanitizeStockVideo(makeClip('libvpx', 0.8, 900, 1600))
  const info = inspect(clean)
  expect(info.streams[0]).toMatchObject({ width: 720, height: 1280 })
  expect(Number(info.format.duration)).toBeCloseTo(0.8, 1)
})

it.skipIf(!hasWebm)('accepts fixed-width eight-byte WebM header sizes and rejects overflows', async () => {
  const source = makeClip('libvpx-vp9', 0.5)
  expect(source[4] & 0x80).toBe(0x80)
  const wide = Buffer.concat([
    source.subarray(0, 4), Buffer.from([1, 0, 0, 0, 0, 0, 0, source[4] & 0x7f]), source.subarray(5)
  ])
  await expect(sanitizeStockVideo(wide)).resolves.toBeInstanceOf(Buffer)
  wide.fill(0xff, 5, 12)
  await expect(sanitizeStockVideo(wide)).rejects.toThrow()
})

it.skipIf(!hasWebm)('refuses invalid doctype, malformed data, audio-only WebM and unusably short clips', async () => {
  const source = makeClip('libvpx-vp9', 0.5)
  const fake = Buffer.from(source)
  fake.write('mkv!', fake.indexOf('webm'))
  const audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=1', '-c:a', 'libopus', '-f', 'webm', 'pipe:1'])
  for (const bytes of [fake, source.subarray(0, 75), audio, makeClip('libvpx-vp9', 0.1)]) {
    await expect(sanitizeStockVideo(bytes)).rejects.toThrow()
  }
})

it.skipIf(!hasWebm)('rejects multiple video tracks and out-of-bounds dimensions', async () => {
  const double = execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x90:r=10:d=0.6', '-map', '0:v', '-map', '0:v',
    '-c:v', 'libvpx-vp9', '-threads', '1', '-deadline', 'realtime', '-f', 'webm', 'pipe:1'
  ])
  await expect(sanitizeStockVideo(double)).rejects.toThrow()
  await expect(sanitizeStockVideo(makeClip('libvpx-vp9', 0.5, 4200, 300))).rejects.toThrow()
})

it.skipIf(!hasWebm)('hands off a queued conversion after a rejected clip', async () => {
  const source = makeClip('libvpx-vp9', 0.5)
  const first = sanitizeStockVideo(source.subarray(0, 75))
  const second = sanitizeStockVideo(source)
  await expect(first).rejects.toThrow()
  await expect(second).resolves.toBeInstanceOf(Buffer)
})

it.skipIf(!hasWebm)('bounds queued work, cancels queued and active jobs, and releases its slot', async () => {
  const source = makeClip('libvpx-vp9', 0.5)
  const active = new AbortController()
  const queued = new AbortController()
  const first = sanitizeStockVideo(source, { signal: active.signal })
  const second = sanitizeStockVideo(source, { signal: queued.signal })
  await expect(sanitizeStockVideo(source)).rejects.toThrow(/busy/i)
  queued.abort()
  await expect(second).rejects.toMatchObject({ name: 'AbortError' })
  active.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  await expect(sanitizeStockVideo(source, { signal: active.signal })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(sanitizeStockVideo(source)).resolves.toBeInstanceOf(Buffer)
})
