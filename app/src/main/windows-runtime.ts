import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { platform } from 'node:os'
import { dirname, isAbsolute, join, win32 } from 'node:path'

// Pinned against Microsoft's Microsoft.VCRedist.2015+.x64 WinGet manifest.
// The executable is downloaded from Microsoft only after explicit consent.
export const VC_RUNTIME = Object.freeze({
  version: '14.52.37029.0',
  url: 'https://download.visualstudio.microsoft.com/download/pr/78d061c5-9ef3-42ab-98ed-3309d1095dc4/9C02C9ED120F671B900E6B9471D890E3B2414117A7E53F4AE2E855466FA2B7C9/VC_redist.x64.exe',
  sha256: '9c02c9ed120f671b900e6b9471d890e3b2414117a7e53f4ae2e855466fa2b7c9',
  bytes: 18863624
})

interface Options {
  python: () => string
  root: string
  request: typeof fetch
  confirm: (details: string) => Promise<boolean>
}

const problem = (userMessage: string) => ({ code: 'WINDOWS_RUNTIME', userMessage })
const cancelled = () => ({ code: 'CANCELLED', userMessage: 'Windows setup cancelled.' })
const repair = () => problem('The media engine could not load. In Windows Settings, open Apps, find Microsoft Visual C++ v14 Redistributable (x64), choose Modify, then Repair. Restart Reel Editor and try again.')
const untrusted = () => problem('The Microsoft installer could not be verified. Nothing was installed. Check your connection and try again.')

// A working engine needs no registry lookup, download, prompt or PowerShell.
// On failure use the OS API for the real system directory, never PATH or SystemRoot.
const PROBE = String.raw`
import json, os
os.environ['ORT_DISABLE_TELEMETRY'] = '1'
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
try:
    import ctranslate2, onnxruntime
except (ImportError, OSError):
    import ctypes, winreg
    path = ctypes.create_unicode_buffer(32768)
    if not 0 < ctypes.windll.kernel32.GetSystemDirectoryW(path, len(path)) < len(path):
        raise OSError('Cannot identify System32')
    missing = False
    for lib in ('msvcp140.dll', 'msvcp140_1.dll'):
        try:
            ctypes.WinDLL(lib, winmode=0x800)  # LOAD_LIBRARY_SEARCH_SYSTEM32
        except OSError:
            missing = True
    versions = []
    for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
        try:
            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64', 0, winreg.KEY_READ | view)
        except FileNotFoundError:
            continue
        with key:
            try:
                if not winreg.QueryValueEx(key, 'Installed')[0]:
                    continue
            except FileNotFoundError:
                pass
            try:
                versions.append(winreg.QueryValueEx(key, 'Version')[0])
            except FileNotFoundError:
                versions.append('.'.join(str(winreg.QueryValueEx(key, name)[0]) for name in ('Major','Minor','Bld','Rbld')))
    print(json.dumps(dict(ok=False, system=path.value, missing=missing, versions=versions)))
else:
    print(json.dumps(dict(ok=True)))
`

// No interpolated commands, URLs, filenames or arguments. Hold a read lock
// from the on-disk hash and Authenticode checks through the visible installer.
// Wait for a second signal so a cancellation during verification cannot launch setup.
const SETUP = String.raw`
$ErrorActionPreference = 'Stop'
$file = [IO.Path]::Combine([Environment]::CurrentDirectory, 'VC_redist.x64.exe')
$lock = [IO.File]::Open($file, 'Open', 'Read', 'Read')
try {
  $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
  if ($hash -ne $env:REEL_EXPECTED_SHA256) { exit 2 }
  $sig = Get-AuthenticodeSignature -LiteralPath $file
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') { exit 2 }
  [Console]::Out.WriteLine('VERIFIED')
  if ([Console]::In.ReadLine() -cne 'OPEN') { exit 3 }
  try {
    $installer = Start-Process -FilePath $file -WindowStyle Normal -Wait -PassThru
  } catch {
    $cause = $_.Exception
    while ($null -ne $cause) {
      if ($cause -is [ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq 1223) {
        [Console]::Out.WriteLine('RESULT 1223')
        exit 0
      }
      $cause = $cause.InnerException
    }
    throw
  }
  [Console]::Out.WriteLine('RESULT ' + ($installer.ExitCode -band 65535))
} finally { $lock.Dispose() }
`

function run(exe: string, args: string[], cwd: string, signal: AbortSignal, setupEnv?: NodeJS.ProcessEnv) {
  signal.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const child = spawn(exe, args, { cwd, env: setupEnv, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    let opened = false
    let stopped = false
    let output = ''
    const stop = () => {
      if (opened || stopped) return // Only the user or Microsoft Setup should close an active installation.
      stopped = true
      child.kill()
      reject(setupEnv ? untrusted() : repair())
    }
    const timer = setTimeout(stop, 60_000)
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdin.on('error', () => { /* a child that exited early is handled below */ })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text: string) => {
      output += text
      if (setupEnv && !opened && !stopped && !signal.aborted && /^VERIFIED\r?\n/.test(output)) {
        opened = true
        cleanup()
        child.stdin.end('OPEN\n')
      }
    })
    child.once('error', () => { cleanup(); reject(setupEnv ? untrusted() : repair()) })
    child.once('close', code => {
      cleanup()
      if (code !== 0) reject(setupEnv && !opened ? untrusted() : repair())
      else resolve(output.trim().split(/\r?\n/).at(-1) ?? '')
    })
  })
}

function currentOrNewer(version: string): boolean {
  const parts = /^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/i.exec(version)
  if (!parts) throw repair()
  for (const [index, expected] of VC_RUNTIME.version.split('.').entries()) {
    const diff = Number(parts[index + 1] ?? 0) - Number(expected)
    if (diff) return diff > 0
  }
  return true
}

async function probe(python: string, signal: AbortSignal): Promise<string | null> {
  if (!isAbsolute(python)) throw repair()
  const data = JSON.parse(await run(python, ['-I', '-B', '-X', 'utf8', '-c', PROBE], dirname(python), signal))
  if (data.ok === true) return null
  if (data.ok !== false || typeof data.system !== 'string' || !/^[a-z]:\\[^\\/:]+\\System32$/i.test(data.system)
    || win32.normalize(data.system) !== data.system
    || !Array.isArray(data.versions) || data.versions.some(currentOrNewer)
    || (!data.versions.length && data.missing !== true)) throw repair()
  return data.system
}

async function download(request: typeof fetch, signal: AbortSignal) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
  const res = await request(VC_RUNTIME.url, { redirect: 'error', credentials: 'omit', signal: timeout })
  const length = res.headers.get('content-length')
  if (res.status !== 200 || res.redirected || !res.body || (length && Number(length) !== VC_RUNTIME.bytes)) {
    await res.body?.cancel()
    throw untrusted()
  }
  const bytes = Buffer.alloc(VC_RUNTIME.bytes)
  let n = 0
  for await (const part of res.body) {
    timeout.throwIfAborted()
    if (n + part.byteLength > bytes.length) throw untrusted()
    bytes.set(part, n)
    n += part.byteLength
  }
  if (n !== bytes.length || createHash('sha256').update(bytes).digest('hex') !== VC_RUNTIME.sha256) throw untrusted()
  return bytes
}

async function ensureRuntime(options: Options, signal: AbortSignal) {
  const python = options.python()
  const system = await probe(python, signal)
  if (!system) return
  signal.throwIfAborted()
  if (!isAbsolute(options.root) || /^[\\/]{2}/.test(options.root)) throw repair()
  const root = await fs.realpath(options.root)
  if (!isAbsolute(root) || /^[\\/]{2}/.test(root)) throw repair()
  const directory = await fs.mkdtemp(join(root, 'vc-runtime-'))
  const file = join(directory, 'VC_redist.x64.exe')
  try {
    signal.throwIfAborted()
    const consent = options.confirm([
      'Local media processing needs Microsoft Visual C++ v14 (x64) ' + VC_RUNTIME.version + '.',
      'Download from Microsoft\n' + VC_RUNTIME.url,
      'Temporary installer\n' + file,
      'Microsoft installs the shared runtime libraries in\n' + system + '\\',
      'Reel Editor will verify the download and open Microsoft Setup. You decide whether to install it. Windows may ask for administrator approval.'
    ].join('\n\n'))
    signal.throwIfAborted()
    const agreed = await Promise.race([consent, new Promise<false>(resolve => {
      signal.addEventListener('abort', () => resolve(false), { once: true })
    })])
    if (!agreed || signal.aborted) throw cancelled()
    const data = await download(options.request, signal)
    signal.throwIfAborted()
    if (await fs.realpath(directory) !== directory) throw untrusted()
    await fs.writeFile(file, data, { flag: 'wx', mode: 0o600 })
    const ps = win32.join(system, 'WindowsPowerShell', 'v1.0')
    const env: NodeJS.ProcessEnv = {
      SystemRoot: win32.dirname(system), WINDIR: win32.dirname(system), ComSpec: win32.join(system, 'cmd.exe'),
      PATH: system, PSModulePath: win32.join(ps, 'Modules'), REEL_EXPECTED_SHA256: VC_RUNTIME.sha256
    }
    for (const key of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramFiles(x86)',
      'ProgramW6432', 'ALLUSERSPROFILE', 'ProgramData', 'PUBLIC', 'SystemDrive', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME']) {
      if (process.env[key]) env[key] = process.env[key]
    }
    const result = await run(win32.join(ps, 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SETUP], directory, signal, env)
    signal.throwIfAborted()
    if (result === 'RESULT 1602' || result === 'RESULT 1223') throw cancelled()
    if (result === 'RESULT 3010' || result === 'RESULT 1641') {
      throw problem('Microsoft Setup needs a Windows restart. Restart Windows before continuing.')
    }
    if (result !== 'RESULT 0' && result !== 'RESULT 1638') throw repair()
    if (await probe(python, signal)) throw repair()
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

export function createWindowsRuntime(options: Options) {
  let ready = false
  let active: { controller: AbortController; result: Promise<void> } | undefined
  function ensure(): Promise<void> {
    if (ready || platform() !== 'win32' || !app.isPackaged) return Promise.resolve()
    if (active) return active.result
    const controller = new AbortController()
    const result = ensureRuntime(options, controller.signal).then(() => {
      controller.signal.throwIfAborted()
      ready = true
    }).catch((err: unknown) => {
      if (controller.signal.aborted) throw cancelled()
      const code = (err as { code?: string })?.code
      if (code === 'WINDOWS_RUNTIME' || code === 'CANCELLED') throw err
      throw problem('Could not prepare the Microsoft runtime. Check your internet connection and free disk space, then try again.')
    }).finally(() => { active = undefined })
    active = { controller, result }
    return result
  }
  return { ensure, cancel: () => active?.controller.abort() }
}
