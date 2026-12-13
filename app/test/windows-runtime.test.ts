import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWindowsRuntime, VC_RUNTIME } from '../src/main/windows-runtime'

const state = vi.hoisted(() => ({
  platform: 'win32', packaged: true, spawn: vi.fn(), fixtureHash: ''
}))
vi.mock('electron', () => ({ app: { get isPackaged() { return state.packaged } } }))
vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(), platform: () => state.platform
}))
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: state.spawn
}))
vi.mock('node:crypto', async importOriginal => {
  const real = await importOriginal<typeof import('node:crypto')>()
  return {
    ...real,
    // No Microsoft installer is stored or executed. Only the successful-path
    // tests substitute a digest for an all-zero buffer of the correct size.
    createHash: (algorithm: string) => state.fixtureHash
      ? { update: () => ({ digest: () => state.fixtureHash }) }
      : real.createHash(algorithm)
  }
})

const missing = { ok: false, system: 'D:\\Windows\\System32', missing: true, versions: [] as string[] }
const healthy = { ok: true }
let root: string
let python: string
let probes: object[]
let setupResult: number | 'untrusted' | 'pending'
let replies: string[]

beforeEach(async () => {
  state.platform = 'win32'
  state.packaged = true
  state.fixtureHash = ''
  state.spawn.mockReset()
  root = await fs.mkdtemp(join(tmpdir(), "Reel & Zoë's test "))
  python = join(root, 'python.exe')
  probes = [missing, healthy]
  setupResult = 0
  replies = []
  state.spawn.mockImplementation((exe: string) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stdin: new PassThrough(),
      kill: vi.fn(() => { child.emit('close', 1) })
    })
    queueMicrotask(() => {
      if (exe === python) {
        child.stdout.write(JSON.stringify(probes.shift() ?? missing) + '\r\n')
        child.emit('close', 0)
      } else if (setupResult === 'untrusted') {
        child.emit('close', 2)
      } else if (setupResult !== 'pending') {
        child.stdin.on('data', text => {
          replies.push(text.toString())
          queueMicrotask(() => {
            child.stdout.write('RESULT ' + setupResult + '\r\n')
            child.emit('close', 0)
          })
        })
        child.stdout.write('VERI')
        child.stdout.write('FIED\r\n')
      }
    })
    return child
  })
})
afterEach(async () => {
  await fs.rm(root, {recursive: true, force: true})
})

function fixture() {
  const confirm = vi.fn(async (_details: string) => true)
  const request = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(VC_RUNTIME.bytes)))
  return { confirm, request, runtime: createWindowsRuntime({ root, python: () => python, request, confirm }) }
}

it('does nothing at construction, on other platforms, or in development', async () => {
  const {runtime, confirm, request} = fixture()
  expect(state.spawn).not.toHaveBeenCalled()
  state.platform = 'linux'
  await runtime.ensure()
  state.platform = 'win32'
  state.packaged = false
  await runtime.ensure()
  expect(state.spawn).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

it('checks isolated imports first, coalesces simultaneous attempts and remembers success', async () => {
  probes = [healthy]
  const { runtime, request, confirm } = fixture()
  const first = runtime.ensure()
  expect(runtime.ensure()).toBe(first)
  await first
  await runtime.ensure()
  expect(state.spawn).toHaveBeenCalledTimes(1)
  const [exe, args, opts] = state.spawn.mock.calls[0]
  expect(exe).toBe(python)
  expect(args.slice(0, 2)).toEqual(['-I', '-B'])
  expect(args.at(-1)).toContain('import ctranslate2, onnxruntime')
  expect(args.at(-1)).toContain('ORT_DISABLE_TELEMETRY')
  expect(opts.shell).toBe(false)
  expect(confirm).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

it('explains the source, temporary file and actual system destination before a download', async () => {
  const { runtime, request, confirm } = fixture()
  confirm.mockResolvedValueOnce(false)
  await expect(runtime.ensure()).rejects.toMatchObject({code: 'CANCELLED'})
  const details = confirm.mock.calls[0][0]
  expect(details).toContain(VC_RUNTIME.url)
  expect(details).toContain(VC_RUNTIME.version)
  expect(details).toContain(await fs.realpath(root))
  expect(details).toContain('VC_redist.x64.exe')
  expect(details).toContain(missing.system)
  expect(request).not.toHaveBeenCalled()
  expect(await fs.readdir(root)).toEqual([])
  await runtime.ensure()
  expect(confirm).toHaveBeenCalledTimes(1)
})

it('suggests repair for a current or newer runtime, unexpected locations or ambiguous failures', async () => {
  for (const current of [
    { ...missing, versions: ['v' + VC_RUNTIME.version] },
    { ...missing, versions: ['14.1.0.0', '14.100.0.0'] },
    { ...missing, versions: ['unrecognized'] },
    { ...missing, missing: false },
    { ...missing, system: 'relative\\powershell' },
    { ...missing, system: 'D:\\..\\System32' }
  ]) {
    probes = [current]
    const { runtime, request, confirm } = fixture()
    await expect(runtime.ensure()).rejects.toMatchObject({code: 'WINDOWS_RUNTIME', userMessage: expect.stringContaining('Repair')})
    expect(request).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  }
})

it('rejects redirects, incomplete or oversized downloads, and wrong SHA-256 content', async () => {
  const { runtime, request } = fixture()
  probes = [missing, missing, missing, missing]
  request.mockResolvedValueOnce(Response.redirect('https://example.org/', 302))
    .mockResolvedValueOnce(new Response(new Uint8Array(3)))
    .mockResolvedValueOnce(new Response('x', {headers: {'Content-Length': String(VC_RUNTIME.bytes + 1)}}))
  for (let i = 0; i < 4; i++) {
    await expect(runtime.ensure()).rejects.toMatchObject({userMessage: expect.stringContaining('verified')})
    expect(await fs.readdir(root)).toEqual([])
  }
  expect(state.spawn.mock.calls.every(([exe]) => exe === python)).toBe(true)
})

it('uses only the pinned Microsoft URL and fixed system PowerShell, then rechecks the imports', async () => {
  state.fixtureHash = VC_RUNTIME.sha256
  probes = [{...missing, versions: ['v14.9.3.0']}, healthy]
  const { runtime, request, confirm } = fixture()
  await Promise.all([runtime.ensure(), runtime.ensure()])
  expect(request).toHaveBeenCalledExactlyOnceWith(VC_RUNTIME.url, expect.objectContaining({redirect:'error', credentials:'omit'}))
  expect(VC_RUNTIME.url).toContain('/' + VC_RUNTIME.sha256.toUpperCase() + '/')
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(state.spawn).toHaveBeenCalledTimes(3)
  const [exe, args, options] = state.spawn.mock.calls[1]
  expect(exe).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  expect(args.slice(0,4)).toEqual(['-NoLogo','-NoProfile','-NonInteractive','-Command'])
  expect(args[4]).toContain('Get-AuthenticodeSignature')
  expect(args[4]).toContain('Microsoft Corporation')
  expect(args[4]).toContain('Get-FileHash')
  expect(args[4]).toContain('-WindowStyle Normal')
  expect(args[4]).not.toMatch(/-Verb RunAs|quiet|passive|\/install|ExecutionPolicy|Set-ItemProperty/i)
  expect(args[4]).not.toContain(root)
  expect(options.shell).toBe(false)
  expect(options.env.REEL_EXPECTED_SHA256).toBe(VC_RUNTIME.sha256)
  expect(replies).toEqual(['OPEN\n'])
  expect(await fs.readdir(root)).toEqual([])
})

it('never approves a bad signature and requires working imports after setup', async () => {
  state.fixtureHash = VC_RUNTIME.sha256
  const { runtime } = fixture()
  setupResult = 'untrusted'
  await expect(runtime.ensure()).rejects.toMatchObject({ userMessage: expect.stringContaining('verified') })
  expect(replies).toEqual([])
  setupResult = 0
  probes = [missing, missing]
  await expect(runtime.ensure()).rejects.toMatchObject({ userMessage: expect.stringContaining('Repair') })
  expect(await fs.readdir(root)).toEqual([])
})

it('handles user cancellation or a required Windows restart', async () => {
  state.fixtureHash = VC_RUNTIME.sha256
  for (const code of [1602, 1223, 3010]) {
    setupResult = code
    probes = [missing]
    await expect(fixture().runtime.ensure()).rejects.toMatchObject(code === 3010
      ? { userMessage: expect.stringContaining('restart') } : { code:'CANCELLED' })
    expect(await fs.readdir(root)).toEqual([])
  }
})

it('cancels an unresolved prompt without making a request', async () => {
  const {runtime, confirm, request} = fixture()
  confirm.mockImplementation(() => new Promise(() => {}))
  const outcome = expect(runtime.ensure()).rejects.toMatchObject({code:'CANCELLED'})
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
  runtime.cancel()
  await outcome
  expect(request).not.toHaveBeenCalled()
  expect(await fs.readdir(root)).toEqual([])
})

it('stops an active transfer and never authorizes a cancelled trust check', async () => {
  const { runtime, request } = fixture()
  probes = [missing, missing]
  request.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new Error('Stopped')))
  }))
  const first = expect(runtime.ensure()).rejects.toMatchObject({code:'CANCELLED'})
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  runtime.cancel()
  await first
  state.fixtureHash = VC_RUNTIME.sha256
  setupResult = 'pending'
  const second = expect(runtime.ensure()).rejects.toMatchObject({code:'CANCELLED'})
  await vi.waitFor(() => expect(state.spawn).toHaveBeenCalledTimes(3))
  runtime.cancel()
  await second
  expect(replies).toEqual([])
  expect(await fs.readdir(root)).toEqual([])
})

const nativeWindows = process.platform === 'win32' && process.env.REELEDITOR_CI_PROBE === '1'
const installedPython = resolve(__dirname, '../release/win-unpacked/resources/python/python.exe')

it.runIf(nativeWindows)(
  'loads the actual packaged Windows runtime without an installation prompt', async () => {
    const native = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    python = installedPython
    state.spawn.mockImplementation((exe, args, opts) => {
      if (exe !== python) throw Error('Only the packaged Python probe should run')
      return native.spawn(exe, args, opts)
    })
    const { runtime, confirm, request } = fixture()
    confirm.mockResolvedValue(false)
    await runtime.ensure()
    expect(confirm).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  }
)

it.runIf(nativeWindows)('checks the native PowerShell script rejects a non-Microsoft file without launching it', async () => {
  // Never fetch or start an installer in CI. The code-signing step checks the
  // packaged Python executable, and stdin explicitly declines any launch.
  const native = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  const crypto = await vi.importActual<typeof import('node:crypto')>('node:crypto')
  probes = [{ ...missing, system: join(process.env.SystemRoot!, 'System32') }]
  state.fixtureHash = VC_RUNTIME.sha256
  setupResult = 'untrusted'
  await expect(fixture().runtime.ensure()).rejects.toMatchObject({ code: 'WINDOWS_RUNTIME' })
  const [exe, args, opts] = state.spawn.mock.calls[1]
  const data = await fs.readFile(installedPython)
  await fs.writeFile(join(root, 'VC_redist.x64.exe'), data, {flag:'wx'})
  // Windows can take tens of seconds to validate the signing chain on a fresh VM.
  // Bound the subprocess separately and give Vitest time to check its exit status.
  const result = native.spawnSync(exe, args, {
    cwd: root, windowsHide: true, encoding: 'utf8', timeout: 90_000, input: 'DECLINE\n',
    env: { ...opts.env, REEL_EXPECTED_SHA256: crypto.createHash('sha256').update(data).digest('hex') }
  })
  expect(result.status, result.stderr).toBe(2)
  expect(result.stdout).not.toContain('VERIFIED')
}, 120_000)
