import { createHash } from 'node:crypto'
import { closeSync, createReadStream, createWriteStream, lstatSync, openSync, promises as fs, readSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import type { InstallInfo, InstallProgress } from '../shared/api'
import release from './codex-release.json'

type Artifact = typeof release.artifacts['linux-x64']
type Progress = (progress: InstallProgress) => void
interface Options {
  root: string
  request: typeof fetch
  progress: Progress
  /** For tests. The renderer can never specify a URL, filename, or digest. */
  artifact?: Artifact
}

export function artifactFor(os: NodeJS.Platform, arch: string): Artifact | null {
  return (release.artifacts as Record<string,Artifact>)[os + '-' + arch] ?? null
}

const error = (userMessage: string) => ({ code: 'CODEX_INSTALL', userMessage })
const integrityError = () => error('The Codex download did not match the verified release. Nothing was installed.')
const redirectHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])

async function download(request: typeof fetch, source: string, signal: AbortSignal) {
  let url = source
  for (let i = 0; i < 4; i++) {
    const res = await request(url, {
      credentials: 'omit', redirect: 'manual', signal,
      headers: { 'User-Agent': 'ReelEditor', Accept: 'application/octet-stream' }
    })
    if (res.status === 200 && res.body) return res.body
    await res.body?.cancel()
    if (![301,302,303,307,308].includes(res.status)) break
    const redirect = new URL(res.headers.get('location') ?? '', url)
    if (redirect.protocol !== 'https:' || !redirectHosts.has(redirect.host) || redirect.username || redirect.password) break
    url = redirect.href
  }
  throw error('Could not get the official Codex download from GitHub. Try again later.')
}

// Verify compressed bytes before parsing them. The release uses a single zstd stream, so there are
// no archive paths, links, package managers or installation scripts to trust.
function verified(expected: number, sha256: string, report?: (n: number) => void) {
  return async function* (input: AsyncIterable<Uint8Array>) {
    const hash = createHash('sha256')
    let n = 0
    let last = -1
    for await (const part of input) {
      n += part.byteLength
      if (n > expected) throw integrityError()
      hash.update(part)
      const pct = Math.floor(n * 100 / expected)
      if (pct !== last) report?.(n)
      last = pct
      yield part
    }
    if (n !== expected || hash.digest('hex') !== sha256) throw integrityError()
  }
}

export function createManagedCodex(options: Options) {
  const spec = options.artifact ?? artifactFor(process.platform, process.arch)
  const folder = join(options.root, 'tools', 'codex', release.version)
  const home = join(options.root, 'ai', 'codex')
  const destination = join(folder, process.platform === 'win32' ? 'codex.exe' : 'codex')
  const source = 'https://github.com/openai/codex/releases/download/rust-v' + release.version + '/' + spec?.file
  let active: AbortController | undefined
  let known = ''

  // Trust only the versioned binary installed here. Hash once per process and again whenever the
  // file changes. A missing or replaced executable never causes a search of the user's PATH.
  function bin(): string | null {
    if (!spec) return null
    try {
      const stat = lstatSync(destination, { bigint: true })
      if (!stat.isFile() || Number(stat.size) !== spec.binarySize) return null
      const expected = join(realpathSync.native(options.root), 'tools', 'codex', release.version, process.platform === 'win32' ? 'codex.exe' : 'codex')
      if (realpathSync.native(destination) !== expected) return null
      const signature = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
      if (signature === known) return destination
      const hash = createHash('sha256')
      const buf = Buffer.allocUnsafe(1024 * 1024)
      const fd = openSync(destination, 'r')
      try {
        let n: number
        while ((n = readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0,n))
      } finally { closeSync(fd) }
      if (hash.digest('hex') !== spec.binarySha256) return null
      known = signature
      return destination
    } catch { return null }
  }

  function info(): InstallInfo | null {
    return spec && {
      version: release.version, source, destination, home,
      bytes: spec.size, sha256: spec.sha256, installed: !!bin()
    }
  }

  async function install(): Promise<InstallInfo> {
    if (!spec) throw error('This platform does not have a verified Codex release yet.')
    if (active) throw error('A Codex download is already in progress.')
    const candidate = info()!
    if (candidate.installed) return candidate
    const ctrl = new AbortController()
    active = ctrl
    const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(15 * 60_000)])
    const report = (stage: InstallProgress['stage'], bytes = spec.size) => options.progress({ bytes, total: spec.size, stage })
    let temp: string | undefined
    try {
      let parent = await fs.realpath(options.root)
      for (const name of ['tools', 'codex', release.version]) {
        parent = join(parent, name)
        try { await fs.mkdir(parent, {mode: 0o700}) }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
        if (!(await fs.lstat(parent)).isDirectory()) throw integrityError()
      }
      if (resolve(await fs.realpath(dirname(destination))) !== parent) throw integrityError()
      temp = await fs.mkdtemp(join(parent, '.install-'))
      const archive = join(temp, 'codex.zst')
      const file = join(temp, 'binary')
      signal.throwIfAborted()
      const body = await download(options.request, source, signal)
      await pipeline(body, verified(spec.size, spec.sha256, n => report('downloading', n)),
        createWriteStream(archive, { flags:'wx',mode:0o600 }), { signal })
      report('unpacking')
      await pipeline(createReadStream(archive), createZstdDecompress(), verified(spec.binarySize, spec.binarySha256),
        createWriteStream(file, { flags:'wx',mode:0o600 }), { signal })
      report('verifying')
      await fs.chmod(file, 0o700)
      signal.throwIfAborted()
      await fs.rename(file, destination)
      if (!bin()) throw integrityError()
      return { ...candidate, installed: true }
    } catch (cause) {
      if (ctrl.signal.aborted) throw { code:'CANCELLED', userMessage:'Download cancelled.' }
      if ((cause as {code?:string}).code === 'CODEX_INSTALL') throw cause
      throw error('Could not install Codex. Check your internet connection and available disk space, then try again.')
    } finally {
      if (temp) await fs.rm(temp, {recursive:true, force:true}).catch(() => {})
      active = undefined
    }
  }
  return { info, bin, install, cancel: () => active?.abort() }
}
