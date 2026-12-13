// Prime Electron's verified cache. Its official installer rechecks the archive and extracts it.
// Run as a separate build process so no download overrides can affect either step.
const { execFileSync } = require('node:child_process')
const { createRequire } = require('node:module')
const { setTimeout: wait } = require('node:timers/promises')

const temporary = new Set(['EAI_AGAIN', 'ECONNABORTED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE',
  'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET'])

function retryDelay(error, attempt) {
  if (attempt >= 3) return null
  const delay = 2 ** attempt
  if (error.response) {
    if (![408, 429, 500, 502, 503, 504].includes(error.response.status)) return null
    const after = error.response.headers.get('retry-after')
    if (after === null) return delay
    if (!/^\d{1,2}$/.test(after) || Number(after) > 60) return null
    return Math.max(delay, Number(after))
  }
  return temporary.has(error.code ?? error.cause?.code) ? delay : null
}

async function prefetch({ version, platform, arch, checksums }, download, pause = wait) {
  const filename = 'electron-v' + version + '-' + platform + '-' + arch + '.zip'
  if (!/^[a-f0-9]{64}$/.test(checksums[filename] ?? '')) {
    throw Error('Missing pinned checksum for ' + filename)
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await download({ artifactName: 'electron', version, platform, arch, checksums })
    } catch (error) {
      const delay = retryDelay(error, attempt)
      if (delay === null) throw error
      await error.response?.body?.cancel()
      console.warn('Temporary Electron download failure. Retrying in ' + delay + 's (' + (attempt + 1) + '/3).')
      await pause(delay * 1000)
    }
  }
}

function configureDownloads(env, setProxy) {
  for (const key of Object.keys(env)) {
    if (/^(?:(?:npm_(?:package_)?config_)?electron_|npm_config_(?:arch|platform)$|force_no_cache$)/i.test(key)) {
      delete env[key]
    }
  }
  // Node fetch does not automatically use npm's HTTPS proxy. Honor an explicit
  // Node opt-out and leave certificate checks and NO_PROXY handling to Node.
  if ((env.HTTPS_PROXY || env.https_proxy) && env.NODE_USE_ENV_PROXY === undefined) setProxy?.()
}

async function main() {
  configureDownloads(process.env, require('node:http').setGlobalProxyFromEnv)
  const electron = createRequire(require.resolve('../node_modules/electron/package.json'))
  const { version } = electron('./package.json')
  if (version !== require('../app/package.json').devDependencies.electron ||
      version !== require('../package-lock.json').packages['node_modules/electron'].version) {
    throw Error('Electron version differs from the app or npm lockfile')
  }
  const { downloadArtifact } = electron('@electron/get')
  await prefetch({ version, platform: process.platform, arch: process.arch,
    checksums: electron('./checksums.json') }, downloadArtifact)
  execFileSync(process.execPath, [electron.resolve('./install.js')], { stdio: 'inherit' })
}

module.exports = { prefetch, configureDownloads }
if (require.main === module) {
  main().catch(error => {
    // A redirect target in the original exception might contain a signed URL.
    console.error('Electron setup failed:', error.response?.status ?? error.code ?? error.cause?.code ?? error.name)
    process.exitCode = 1
  })
}
