import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClaudeKey } from '../src/main/claude-key'

const storage = vi.hoisted(() => ({
  platform: 'linux',
  isEncryptionAvailable: vi.fn<() => boolean>(),
  getSelectedStorageBackend: vi.fn<() => string>(),
  encryptString: vi.fn<(key: string) => Buffer>(),
  decryptString: vi.fn<(data: Buffer) => string>()
}))
vi.mock('electron', () => ({ safeStorage: storage }))
vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(), platform: () => storage.platform
}))

let work: string
let root: string
let key: string

beforeEach(async () => {
  vi.resetAllMocks()
  work = await fs.mkdtemp(join(tmpdir(), 'Reel key test '))
  root = join(work, 'Private settings')
  key = 'test-only-' + randomUUID()
  storage.platform = 'linux'
  storage.isEncryptionAvailable.mockReturnValue(true)
  storage.getSelectedStorageBackend.mockReturnValue('gnome_libsecret')
  // Only opaque identifiers reach the filesystem. No real account or OS keyring.
  const entries = new Map<string, string>()
  storage.encryptString.mockImplementation(value => {
    const id = createHash('sha256').update(value).digest()
    entries.set(id.toString('hex'), value)
    return id
  })
  storage.decryptString.mockImplementation(data => {
    const result = entries.get(data.toString('hex'))
    if (!result) throw Error('Bad keychain input: ' + key)
    return result
  })
})

afterEach(async () => {
  await fs.rm(work, { recursive: true, force: true })
})

async function safeRejection(action: Promise<unknown>) {
  const problem = await action.catch((e: unknown) => e)
  expect(problem).toMatchObject({ code: 'CLAUDE_KEY', userMessage: expect.any(String) })
  expect(String(problem) + JSON.stringify(problem)).not.toContain(key)
  expect(problem).not.toHaveProperty('cause')
}

it('persists only private, opaque bytes and reads from a new instance without exposing data in status', async () => {
  const entry = createClaudeKey(root)
  const { destination } = entry.info()
  expect(entry.info()).toEqual({ saved: false, secure: true, destination: join(root, 'claude-key.bin') })
  expect(await entry.get()).toBeNull()
  expect(await fs.readdir(work)).toEqual([])
  await entry.set(key)
  expect(entry.info()).toEqual({ saved: true, secure: true, destination })
  expect(storage.decryptString).not.toHaveBeenCalled()
  expect(await fs.readdir(root)).toEqual(['claude-key.bin'])
  const ciphertext = await fs.readFile(destination)
  expect(ciphertext).toEqual(storage.encryptString.mock.results[0].value)
  expect(ciphertext.includes(key)).toBe(false)
  if (process.platform !== 'win32') {
    expect((await fs.stat(root)).mode & 0o777).toBe(0o700)
    expect((await fs.stat(destination)).mode & 0o777).toBe(0o600)
  }
  expect(await createClaudeKey(root).get()).toBe(key)
  await entry.forget()
  await entry.forget()
  expect(entry.info().saved).toBe(false)
  expect(await entry.get()).toBeNull()
  expect(await fs.readdir(root)).toEqual([])
})

it('orders reads, replacements and forgetting across concurrent requests', async () => {
  const entry = createClaudeKey(root)
  const [,, first,, second,, absent] = await Promise.all([
    entry.set(key), entry.set(key + '-2'), entry.get(), entry.set(key + '-3'),
    entry.get(), entry.forget(), entry.get()
  ])
  expect(first).toBe(key + '-2')
  expect(second).toBe(key + '-3')
  expect(absent).toBeNull()
  expect(await fs.readdir(root)).toEqual([])
})

it.each(['basic_text', 'unknown', 'unreviewed'])('keeps keys in memory with Linux backend %s', async backend => {
  storage.getSelectedStorageBackend.mockReturnValue(backend)
  const entry = createClaudeKey(root)
  await entry.set(key)
  expect(entry.info()).toEqual({ saved: true, secure: false, destination: expect.stringContaining('Memory') })
  expect(await entry.get()).toBe(key)
  expect(await createClaudeKey(root).get()).toBeNull()
  await entry.set(key + '-2')
  expect(await entry.get()).toBe(key + '-2')
  await entry.forget()
  expect(entry.info().saved).toBe(false)
  expect(await entry.get()).toBeNull()
  expect(await fs.readdir(work)).toEqual([])
  expect(storage.encryptString).not.toHaveBeenCalled()
  expect(storage.decryptString).not.toHaveBeenCalled()
})

it.each(['kwallet', 'kwallet5', 'kwallet6'])('accepts Linux keyring %s', async backend => {
  storage.getSelectedStorageBackend.mockReturnValue(backend)
  const entry = createClaudeKey(root)
  await entry.set(key)
  expect(entry.info().secure).toBe(true)
  expect(await createClaudeKey(root).get()).toBe(key)
})

it.each(['darwin', 'win32'])('uses OS storage without a Linux backend on %s', async platform => {
  storage.platform = platform
  const entry = createClaudeKey(root)
  await entry.set(key)
  expect(storage.getSelectedStorageBackend).not.toHaveBeenCalled()
  expect(await createClaudeKey(root).get()).toBe(key)
})

it('falls back to this session if keychain availability throws and never upgrades a key silently', async () => {
  storage.isEncryptionAvailable.mockImplementation(() => { throw Error(key) })
  const entry = createClaudeKey(root)
  await entry.set(key)
  storage.isEncryptionAvailable.mockReturnValue(true)
  expect(entry.info().secure).toBe(false)
  expect(await entry.get()).toBe(key)
  expect(await fs.readdir(work)).toEqual([])
  await entry.forget()
  expect(entry.info()).toMatchObject({ secure: true, saved: false })
})

it('leaves an inaccessible key untouched until it is forgotten or replaced', async () => {
  const entry = createClaudeKey(root)
  await entry.set(key)
  storage.isEncryptionAvailable.mockReturnValue(false)
  expect(await entry.get()).toBeNull()
  expect(storage.decryptString).not.toHaveBeenCalled()
  storage.isEncryptionAvailable.mockReturnValue(true)
  expect(await entry.get()).toBe(key)
  storage.isEncryptionAvailable.mockReturnValue(false)
  await entry.set(key + '-session')
  expect(await entry.get()).toBe(key + '-session')
  storage.isEncryptionAvailable.mockReturnValue(true)
  expect(await createClaudeKey(root).get()).toBeNull()
  await entry.set(key)
  storage.isEncryptionAvailable.mockReturnValue(false)
  await entry.forget()
  expect(await fs.readdir(root)).toEqual([])
})

it('rejects plaintext output, encryption failures and backend changes before any file is written', async () => {
  const entry = createClaudeKey(root)
  storage.encryptString.mockImplementationOnce(() => { throw Error(key) })
  await safeRejection(entry.set(key))
  storage.encryptString.mockReturnValueOnce(Buffer.from(key))
  await safeRejection(entry.set(key))
  storage.getSelectedStorageBackend.mockReturnValueOnce('gnome_libsecret').mockReturnValueOnce('basic_text')
  await safeRejection(entry.set(key))
  expect(await fs.readdir(work)).toEqual([])
})

it('reports a damaged record without copying provider or filesystem errors into the result', async () => {
  const entry = createClaudeKey(root)
  const { destination } = entry.info()
  await fs.mkdir(root)
  await fs.writeFile(destination, 'broken', { mode: 0o600 })
  await safeRejection(entry.get())
  expect(storage.decryptString).toHaveBeenCalledTimes(1)
  await fs.truncate(destination, 128 * 1024)
  await safeRejection(entry.get())
  expect(storage.decryptString).toHaveBeenCalledTimes(1)
  await entry.forget()
  expect(await fs.readdir(root)).toEqual([])
})

it('rejects relative, traversal and network settings roots before any storage operation', () => {
  for (const path of ['relative', '//example.invalid/unsafe', root + '/../other']) {
    expect(() => createClaudeKey(path)).toThrow()
  }
  expect(storage.isEncryptionAvailable).not.toHaveBeenCalled()
})

it('blocks linked ancestor folders and linked key files including hard links', async () => {
  const other = join(work, 'other')
  await fs.mkdir(other)
  const outside = join(other, 'keep')
  await fs.writeFile(outside, 'preserved')
  const link = join(work, 'linked')
  await fs.symlink(other, link, process.platform === 'win32' ? 'junction' : 'dir')
  const entry = createClaudeKey(root)
  const { destination } = entry.info()
  await fs.mkdir(root)
  await fs.link(outside, destination)
  for (const unsafe of [entry, createClaudeKey(join(link, 'nested'))]) {
    await safeRejection(unsafe.get())
    await safeRejection(unsafe.set(key))
    await safeRejection(unsafe.forget())
  }
  await fs.unlink(destination)
  if (process.platform !== 'win32') {
    await fs.symlink(outside, destination)
    await safeRejection(entry.get())
    await safeRejection(entry.set(key))
    await safeRejection(entry.forget())
    expect((await fs.lstat(destination)).isSymbolicLink()).toBe(true)
  }
  expect(await fs.readFile(outside, 'utf8')).toBe('preserved')
  expect(await fs.readdir(other)).toEqual(['keep'])
  expect(storage.decryptString).not.toHaveBeenCalled()
})
