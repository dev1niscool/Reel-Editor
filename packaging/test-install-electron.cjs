const assert = require('node:assert/strict')
const test = require('node:test')
const { prefetch, configureDownloads } = require('./install-electron.cjs')

const options = {
  version: '1.2.3', platform: 'linux', arch: 'x64',
  checksums: { 'electron-v1.2.3-linux-x64.zip': 'a'.repeat(64) }
}

function http(status, after = null) {
  return { response: { status, headers: { get: name => name === 'retry-after' ? after : null } } }
}

test('temporary HTTP and transport errors retry with the exact pinned checksum', async () => {
  const errors = [http(429, '10'), { cause: { code: 'ECONNRESET' } }]
  const waits = []
  let attempts = 0
  const result = await prefetch(options, async params => {
    attempts++
    assert.deepEqual(params, { ...options, artifactName: 'electron' })
    if (errors.length) throw errors.shift()
    return 'verified.zip'
  }, ms => waits.push(ms))
  assert.equal(result, 'verified.zip')
  assert.deepEqual(waits, [10000, 4000])
  assert.equal(attempts, 3)
})

test('persistent temporary errors are bounded', async () => {
  for (const error of [http(408), http(500), http(502), http(503), http(504),
    { code: 'EAI_AGAIN' }, { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }]) {
    const waits = []
    let attempts = 0
    await assert.rejects(prefetch(options, async () => { attempts++; throw error }, ms => waits.push(ms)),
      thrown => thrown === error)
    assert.deepEqual(waits, [2000, 4000])
    assert.equal(attempts, 3)
  }
})

test('integrity failures, TLS, permanent errors and long Retry-After stop immediately', async () => {
  for (const error of [http(401), http(403), http(404), http(501), http(429, '100'),
    http(503, 'Tue, 15 Dec 2026 16:00:00 GMT'), { code: 'EACCES' }, { code: 'ENOTFOUND' },
    new Error('checksum mismatch'), { cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } },
    { code: 'ERR_TLS_CERT_ALTNAME_INVALID', cause: { code: 'ECONNRESET' } }]) {
    let attempts = 0
    await assert.rejects(prefetch(options, async () => { attempts++; throw error }, assert.fail),
      thrown => thrown === error)
    assert.equal(attempts, 1)
  }
})

test('missing or malformed checksums never start a download', async () => {
  for (const checksums of [{}, { 'electron-v1.2.3-linux-x64.zip': 'bad' }]) {
    await assert.rejects(prefetch({ ...options, checksums }, assert.fail, assert.fail), /Missing pinned checksum/)
  }
})

test('a configured proxy preserves TLS and checksum enforcement and honors opt-out', () => {
  for (const key of ['HTTPS_PROXY', 'https_proxy']) {
    const expected = { [key]: 'http://example.invalid:8080', NO_PROXY: 'localhost' }
    const env = { ...expected, ELECTRON_MIRROR: 'invalid', npm_config_electron_use_remote_checksums: '1',
      ELECTRON_OVERRIDE_DIST_PATH: 'invalid', force_no_cache: 'true', npm_config_platform: 'other' }
    let calls = 0
    configureDownloads(env, () => calls++)
    assert.deepEqual(env, expected)
    assert.equal(calls, 1)
    configureDownloads({ ...env, NODE_USE_ENV_PROXY: '0' }, assert.fail)
  }
  configureDownloads({}, assert.fail)
})
