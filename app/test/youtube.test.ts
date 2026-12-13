import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMusicSearch } from '../src/main/youtube'
import { binDir, libraryDir, reelEditorRoot } from '../src/main/paths'
import { listLibrary } from '../src/main/library'
import { pathFromMediaUrl } from '../src/main/media-url'
import { APP_DIR, PYTHON, setupPaths } from './helpers'

const key = 'abcde_Xy-12'
const source = 'https://www.youtube.com/watch?v=' + key
const hit = { videoId: key, title: 'Coastline', channel: 'Éva - Topic', duration: 180 }
let home: string
let helper: string

// This subprocess has no networking. All media in these tests is a generated tone.
// The real main-process validation, subprocess isolation, FFmpeg and saving run unchanged.
const fixturePython = `
import json, os, pathlib, shutil, sys, time
root = pathlib.Path(__file__).parent
cfg = json.loads((root / 'fixture.json').read_text(encoding='utf-8'))
task = json.load(sys.stdin)
assert sys.flags.isolated and sys.flags.dont_write_bytecode
assert len(sys.argv) == 1
assert os.environ.get('YTDLP_NO_PLUGINS') == '1'
assert os.environ.get('DENO_NO_UPDATE_CHECK') == '1'
assert os.environ.get('DENO_NO_PROMPT') == '1'
assert os.environ.get('HOME') == os.getcwd()
assert 'OPENAI_API_KEY' not in os.environ and 'HTTPS_PROXY' not in os.environ
assert 'REELENGINE_ROOT' not in os.environ and 'PYTHONPATH' not in os.environ
assert ('REEL_DENO' in os.environ) == (task['op'] == 'import')
with (root / 'calls.txt').open('a', encoding='utf-8') as file:
    print(json.dumps(dict(task=task, cwd=os.getcwd())), file=file)
if cfg.get('sleep'): time.sleep(60)
if cfg.get('flood'):
    print('x' * 200000)
    sys.exit(0)
if cfg.get('error'):
    print(json.dumps({'error': cfg['error'], 'details': 'secret file or URL'}))
elif task['op'] == 'import':
    ext = cfg.get('ext', 'm4a')
    if ext in ('webm', 'm4a'):
        shutil.copyfile(root / ('fixture.' + ext), 'source.' + ext)
    print(json.dumps({'progress': 65}))
    print(json.dumps({'result': dict(ext=ext, size=cfg.get('size') or os.stat('source.' + ext).st_size,
        videoId=cfg.get('replyId') or task['videoId'], duration=task['duration'])}))
else:
    print(json.dumps(dict(result={'items': cfg.get('items', [])})))
`

async function setup(config: Record<string, unknown>) {
  await writeFile(join(helper, 'fixture.json'), JSON.stringify(config))
}

async function calls(): Promise<{ task: Record<string, unknown>; cwd: string }[]> {
  const text = await readFile(join(helper, 'calls.txt'), 'utf8').catch(() => '')
  return text.trim().split('\n').filter(Boolean).map(row => JSON.parse(row))
}

function api() {
  const progress = vi.fn()
  const openExternal = vi.fn(async (_url: string) => {})
  const search = createMusicSearch({
    python: () => PYTHON, engineDir: () => dirname(helper), deno: () => join(helper, 'deno'),
    ffmpeg: () => 'ffmpeg', progress, openExternal
  })
  return { ...search, progress, openExternal }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'reel-search-test-'))
  setupPaths(join(home, 'Zoë 文档'))
  helper = join(home, 'test engine', 'reelengine')
  await mkdir(helper, { recursive: true })
  await writeFile(join(helper, 'youtube_music.py'), fixturePython)
  await setup({ items: [hit] })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

describe('explicit YouTube music selection', () => {
  it('rejects non-YouTube URLs, credentials, malformed links, paths and arbitrary import IDs without starting a process', async () => {
    const service = api()
    expect(await service.search('   ')).toEqual([])
    for (const query of [
      'https://example.com/music', 'https://youtube.com.evil.invalid/watch?v=' + key,
      'http://youtu.be/' + key, 'https://someone@youtube.com/watch?v=' + key,
      'https://www.youtube.com:9000/watch?v=' + key, 'https://www.youtube.com/playlist?list=12',
      source + '&v=' + key, source + '&redirect=https://evil.invalid', source + '#fragment',
      'https://youtu.be/../' + key, 'https://youtu.be/short', 'https://youtu.be/' + key + '/next',
      'https://127.0.0.1:9000', 'file:///Users/name/movie.mov', 'C:\\Music\\demo.wav', '/home/me/file.mp3',
      '--exec=untrusted', 'ytsearch20:attempt', 'é'.repeat(161), 'one\ntwo', 'query\u202e'
    ]) await expect(service.search(query)).rejects.toMatchObject({ code: 'MUSIC_QUERY' })
    await expect(service.importTrack(key)).rejects.toMatchObject({ code: 'MUSIC_EXPIRED' })
    await expect(service.openSource(source)).rejects.toMatchObject({ code: 'MUSIC_EXPIRED' })
    expect(await calls()).toEqual([])
    expect(service.openExternal).not.toHaveBeenCalled()
    expect(existsSync(reelEditorRoot())).toBe(false)
  })

  it('searches only on demand and puts the matching Topic and official audio ahead of music videos', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'private')
    vi.stubEnv('REELENGINE_ROOT', '/private/project')
    vi.stubEnv('HTTPS_PROXY', 'https://private.invalid')
    const row = (n: number, extra: object) => ({ ...hit, videoId: String(n).padStart(11, '0'), ...extra })
    await setup({ items: [
      row(1, { title: 'Eva — Coastline (Official Music Video)', channel: 'EvaVEVO' }),
      row(2, { title: 'Not the song', channel: 'Another - Topic' }),
      row(3, { title: 'Coastline [Official Audio]', channel: 'Éva' }),
      row(4, { title: 'Coastline (Live stream)' }),
      row(5, { duration: 901 }), row(6, { duration: 0 }), row(7, { is_live: true }),
      row(8, { availability: 'private' }), row(9, { has_drm: true }),
      row(10, { title: 'Coastline karaoke' }), row(11, { title: 'Coastline', channel: 'Éva' }),
      hit, hit, null, { ...hit, videoId: '../../file' }
    ] })
    const service = api()
    const results = await service.search('  Eva   Coastline ')
    expect(results.map(r => r.kind)).toEqual(['topic', 'audio', 'other', 'video'])
    expect(results[0]).toMatchObject({ title: 'Coastline', artist: 'Éva', duration: 180, source })
    expect(results[0].id).not.toBe(key)
    results[0].source = 'https://other.invalid/'
    await service.openSource(results[0].id)
    expect(service.openExternal).toHaveBeenCalledWith(source)
    const queries = await calls()
    expect(queries.map(c => c.task)).toEqual([{ op: 'search', query: 'Eva Coastline' }])
    expect(existsSync(queries[0].cwd)).toBe(false)
    expect(existsSync(libraryDir())).toBe(false)
  })

  it('converts a shared video link into one ID, ignores unrelated results and expires the selection', async () => {
    const service = api()
    await setup({ items: [{ ...hit, videoId: '01234567890' }, hit] })
    const [first] = await service.search('https://youtu.be/' + key + '?si=private42&t=90')
    expect(first.source).toBe(source)
    const again = await service.search('https://music.youtube.com/watch?v=' + key)
    expect(again).toHaveLength(1)
    expect(again[0].id).not.toBe(first.id)
    expect((await calls()).map(c => c.task)).toEqual(Array(2).fill({ op: 'lookup', videoId: key }))
    await expect(service.importTrack(first.id)).rejects.toMatchObject({ code: 'MUSIC_EXPIRED' })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60 * 1000)
    await expect(service.importTrack(again[0].id)).rejects.toMatchObject({ code: 'MUSIC_EXPIRED' })
    await expect(service.openSource(again[0].id)).rejects.toMatchObject({ code: 'MUSIC_EXPIRED' })
    expect(await calls()).toHaveLength(2)
  })

  it.each(['m4a', 'webm'])('imports only the exact selected %s, strips metadata and never overwrites another track or its private provenance', async ext => {
    const item = { ...hit, title: 'Coastline / ..\\ <bad>\u202e', duration: 2 }
    await setup({ items: [item], ext })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=443:duration=2',
      '-metadata', 'title=private metadata', '-metadata', 'artist=private author',
      '-c:a', ext === 'm4a' ? 'aac' : 'libopus', join(helper, 'fixture.' + ext)])
    const service = api()
    const [chosen] = await service.search(source)
    expect(chosen.title).not.toMatch(/[<>\u202e]/)
    chosen.title = 'Changed by renderer'
    const first = await service.importTrack(chosen.id)
    const original = await readFile(first.path)
    const second = await service.importTrack(chosen.id)
    expect(second.path).not.toEqual(first.path)
    expect((await readFile(first.path)).equals(original)).toBe(true)
    expect(first.name).toMatch(/\.m4a$/)
    expect(dirname(first.path)).toBe(binDir('music'))
    expect(pathFromMediaUrl(first.url)).toBe(first.path)
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_format', '-show_streams', first.path], { encoding: 'utf8' }))
    expect(probe.streams).toHaveLength(1)
    expect(probe.streams[0]).toMatchObject({ codec_name: 'aac', sample_rate: '48000', channels: 2 })
    expect(Number(probe.format.duration)).toBeCloseTo(2, 1)
    expect(JSON.stringify(probe)).not.toContain('private')
    const sidecar = join(binDir('music'), '.' + first.name + '.credits.json')
    const credit = JSON.parse(await readFile(sidecar, 'utf8'))
    expect(credit).toMatchObject({ source, provider: 'YouTube', artist: 'Éva', license: 'unknown' })
    expect(credit.title).not.toBe(chosen.title)
    expect(JSON.stringify(credit)).not.toContain(home)
    if (process.platform !== 'win32') expect((await stat(sidecar)).mode & 0o777).toBe(0o600)
    expect((await listLibrary()).find(b => b.key === 'music')?.files).toHaveLength(2)
    expect(service.progress).toHaveBeenCalledWith(expect.objectContaining({ pct: 100 }))
    const requests = await calls()
    expect(requests.map(r => r.task)).toEqual([{ op: 'lookup', videoId: key },
      { op: 'import', videoId: key, duration: 2 }, { op: 'import', videoId: key, duration: 2 }])
    for (const r of requests) await expect(access(r.cwd)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 90_000)

  it('reports blocked searches, missing tools and unsafe or oversized responses without trusting helper text', async () => {
    const service = api()
    for (const [error, code] of [['RESTRICTED', 'MUSIC_RESTRICTED'], ['NETWORK', 'MUSIC_NETWORK'],
      ['MISSING', 'MUSIC_MISSING'], ['SIZE', 'MUSIC_SIZE'], ['NO_AUDIO', 'MUSIC_NO_AUDIO'],
      ['strange message', 'MUSIC_UNAVAILABLE']]) {
      await setup({ error })
      await expect(service.search('artist')).rejects.toMatchObject({ code, userMessage: expect.not.stringContaining('secret') })
    }
    await setup({ flood: true })
    await expect(service.search('artist')).rejects.toMatchObject({ code: 'MUSIC_UNAVAILABLE' })
    await setup({ items: [hit], ext: '../../raw', size: 1 })
    const [chosen] = await service.search(source)
    await expect(service.importTrack(chosen.id)).rejects.toMatchObject({ code: 'MUSIC_UNAVAILABLE' })
    await setup({ ext: '../../raw', size: 100 * 1024 * 1024 })
    await expect(service.importTrack(chosen.id)).rejects.toMatchObject({ code: 'MUSIC_UNAVAILABLE' })
    expect(existsSync(libraryDir())).toBe(false)
  })

  it('cancels the active child group, rejects overlapping work and cleans the scratch directory', async () => {
    const service = api()
    await setup({ sleep: true })
    const pending = service.search('artist')
    await vi.waitFor(async () => { expect(await calls()).toHaveLength(1) }, { timeout: 10000 })
    await expect(service.search('second')).rejects.toMatchObject({ code: 'MUSIC_BUSY' })
    service.cancel()
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(existsSync((await calls())[0].cwd)).toBe(false)
    await setup({ items: [] })
    expect(await service.search('artist')).toEqual([])
  })
})

describe('music request and storage boundaries', () => {
  it('terminates a stalled child on the search deadline', async () => {
    const realTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms?: number) =>
      realTimeout(callback, ms === 30_000 ? 200 : ms)) as typeof globalThis.setTimeout)
    const service = api()
    await setup({ sleep: true })
    await expect(service.search('artist')).rejects.toMatchObject({ code: 'MUSIC_TIMEOUT' })
    for (const entry of await calls()) expect(existsSync(entry.cwd)).toBe(false)
  })

  it('does not follow a linked Music folder, trust a changed ID, or save a damaged stream', async () => {
    const service = api()
    await setup({ items: [{ ...hit, duration: 2 }] })
    const [selected] = await service.search(source)
    const path = join(helper, 'fixture.m4a')
    await writeFile(path, 'not audio')
    await setup({ replyId: '00000000000' })
    await expect(service.importTrack(selected.id)).rejects.toMatchObject({ code: 'MUSIC_UNAVAILABLE' })
    await setup({})
    await expect(service.importTrack(selected.id)).rejects.toMatchObject({ code: 'MUSIC_CONVERT' })
    expect(existsSync(libraryDir())).toBe(false)
    const other = join(home, 'elsewhere')
    await mkdir(other)
    await mkdir(libraryDir(), { recursive: true })
    await symlink(other, binDir('music'), process.platform === 'win32' ? 'junction' : 'dir')
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=2', '-c:a', 'aac', path])
    await expect(service.importTrack(selected.id)).rejects.toMatchObject({ code: 'MUSIC_SAVE' })
    expect(await readdir(other)).toEqual([])
  }, 90_000)
})

const engine = resolve(APP_DIR, '..', 'engine')
const program = join(engine, 'reelengine', 'youtube_music.py')
const venv = join(engine, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
function pythonCheck(code: string) {
  return execFileSync(existsSync(venv) ? venv : PYTHON, ['-I', '-B', '-X', 'utf8', '-c', code, program], {
    cwd: home, encoding: 'utf8', windowsHide: true, timeout: 20000
  })
}

describe('isolated Python music helper', () => {
  it('restricts endpoint, redirects, format, public availability, duration and transfer size', () => {
    pythonCheck(`
import io, runpy, sys, email.message
m = runpy.run_path(sys.argv[1])
allowed = m['allowed']
assert allowed('https://www.youtube.com/youtubei/v1/search')
assert allowed('https://www.youtube.com/s/player/abc/player/en_US/base.js')
for url in ('http://www.youtube.com/watch', 'https://www.youtube.com.evil.invalid/watch',
            'https://name@www.youtube.com/watch', 'https://www.youtube.com:81/watch',
            'file:///tmp/song', 'https://127.0.0.1/watch', 'https://www.youtube.com/redirect'):
    assert not allowed(url), url
audio = 'https://media.googlevideo.com/videoplayback?id=abc'
assert not allowed(audio) and allowed(audio, audio=True)
assert not allowed(audio.replace('.com/', '.com.evil.invalid/'), audio=True)
assert not allowed(audio.replace('videoplayback', 'stream.m3u8'), audio=True)
error = m['MusicError']
def rejected(fn, code):
    try: fn()
    except error as exc: assert str(exc) == code
    else: raise AssertionError(code)
rejected(lambda: m['NoRedirect']().redirect_request(), 'RESTRICTED')
video = {'id':'abcde_Xy-12', 'duration':900, 'availability':'public'}
assert m['valid_video'](video)
for bad in ({'duration':901}, {'age_limit':18}, {'availability':'private'}, {'availability':'unlisted'},
            {'is_live':True}, {'live_status':'is_upcoming'}, {'has_drm':True}, {'ie_key':'YoutubeTab'}):
    assert not m['valid_video']({**video, **bad})
good = {'ext':'m4a', 'acodec':'mp4a.40.2', 'vcodec':'none', 'url':audio}
assert m['choose_format']([good]) == good
for bad in ({'has_drm':True}, {'vcodec':'avc'}, {'protocol':'m3u8_native'}, {'url':'https://other.invalid/'},
            {'fragments':[{}]}, {'filesize':m['AUDIO_LIMIT'] + 1}, {'ext':'exe'}, {'acodec':'unknown'}):
    rejected(lambda: m['choose_format']([{**good, **bad}]), 'NO_AUDIO')
transport = m['Transport']()
def response(req, **kw):
    assert not req.has_header('Cookie') and not req.has_header('Authorization')
    body = io.BytesIO(b'tiny')
    body.status, body.url = 200, req.full_url
    body.headers = email.message.Message()
    body.headers['Content-Type'] = 'audio/mp4'
    body.headers['Content-Length'] = str(m['AUDIO_LIMIT'] + 1)
    return body
transport.opener.open = response
rejected(lambda: transport.audio(good, {'Authorization':'secret', 'Cookie':'user'}), 'SIZE')
`)
  })

  it('runs the installed search and watch extractors against synthetic YouTube responses, with all network blocked', context => {
    // CI jobs that only install the offline engine do not need the optional music wheels.
    if (!pythonCheck('import importlib.util; print(bool(importlib.util.find_spec("yt_dlp")))').includes('True')) {
      context.skip('Optional yt-dlp package not installed.')
      return
    }
    const output = pythonCheck(`
import io, os, email.message, json, runpy, socket, sys, urllib.request, pathlib
def deny(*args, **kwargs): raise AssertionError('Unexpected network connection')
socket.socket.connect = socket.getaddrinfo = deny
os.environ.pop('REEL_DENO', None)
m = runpy.run_path(sys.argv[1])
key = 'abcde_Xy-12'
tone = b'synthetic audio fixture'
media_requests, searches = [], []
video = {'videoId':key, 'title':'Coastline', 'author':'Eva - Topic', 'lengthSeconds':'180',
         'isPrivate':False, 'isLiveContent':False, 'isCrawlable':True}
fmt = {'itag':140, 'url':'https://audio.googlevideo.com/videoplayback?itag=140',
       'mimeType':'audio/mp4; codecs="mp4a.40.2"', 'bitrate':126000, 'audioChannels':2,
       'audioSampleRate':'48000', 'quality':'tiny', 'audioQuality':'AUDIO_QUALITY_MEDIUM',
       'contentLength':str(len(tone)), 'approxDurationMs':'180000'}
info = {'videoDetails':video, 'playabilityStatus':{'status':'OK'}, 'streamingData':{'adaptiveFormats':[fmt]},
        'microformat':{'playerMicroformatRenderer':{'isFamilySafe':True, 'isUnlisted':False, 'category':'Music'}}}
data = {'contents':{'twoColumnWatchNextResults':{'results':{'results':{'contents':[
    {'videoPrimaryInfoRenderer':{'title':{'runs':[{'text':'Coastline'}]}}}]}}}}}
def response(self, req, **kwargs):
    assert not req.has_header('Cookie') and not req.has_header('Authorization')
    kind = 'application/json'
    if 'googlevideo.com' in req.full_url:
        media_requests.append(req.full_url)
        payload, kind = tone, 'audio/mp4'
    elif req.get_method() == 'GET':
        payload = ('<script>ytcfg.set({});</script><script>var ytInitialPlayerResponse = ' +
                   json.dumps(info) + ';</script><script>var ytInitialData = ' + json.dumps(data) + ';</script>').encode()
    elif '/search' in req.full_url:
        searches.append(json.loads(req.data)['query'])
        item = {'videoId':key, 'title':{'runs':[{'text':'Coastline'}]},
                'ownerText':{'runs':[{'text':'Eva - Topic'}]}, 'lengthText':{'simpleText':'3:00'}}
        contents = [{'itemSectionRenderer':{'contents':[{'videoRenderer':item}]}}]
        payload = json.dumps({'contents':{'twoColumnSearchResultsRenderer':{
            'primaryContents':{'sectionListRenderer':{'contents':contents}}}}}).encode()
    elif '/player' in req.full_url: payload = json.dumps(info).encode()
    elif '/next' in req.full_url: payload = json.dumps(data).encode()
    else: raise AssertionError('Unexpected endpoint')
    body = io.BytesIO(payload)
    body.headers = email.message.Message()
    body.headers['Content-Type'] = kind
    body.status, body.url = 200, req.full_url
    return body
urllib.request.OpenerDirector.open = response
assert m['run']({'op':'search','query':'Eva Coastline'})['items'][0]['channel'] == 'Eva - Topic'
assert searches == ['Eva Coastline','Eva Coastline official audio']
assert m['run']({'op':'lookup','videoId':key})['items'][0]['title'] == 'Coastline'
assert not media_requests
assert m['run']({'op':'import','videoId':key,'duration':180})['ext'] == 'm4a'
assert media_requests == [fmt['url']]
assert pathlib.Path('source.m4a').read_bytes() == tone
print('fixture passed')
`)
    expect(output).toContain('fixture passed')
  })
})
