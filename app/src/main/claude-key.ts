// Main process only. The renderer can inspect storage status, never the key.
import { safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { constants, promises as fs, type Stats } from 'node:fs'
import { platform } from 'node:os'
import { join, parse, resolve } from 'node:path'
import { isLocalAbsolutePath } from './inside-folder'
import { checkedLocalStat } from './local-files'
import { renameWithRetry, serialized } from './store'

const MAX_BYTES = 64 * 1024
const MEMORY = 'Memory only until you quit Reel Editor'

function unavailable() {
  const userMessage = 'Could not access the Claude API key safely. Check your system keychain and the app’s data folder.'
  return Object.assign(new Error(userMessage), { code: 'CLAUDE_KEY', userMessage })
}

function canEncrypt(): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    // Linux can report encryption available using a public fallback password.
    return platform() !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']
      .includes(safeStorage.getSelectedStorageBackend())
  } catch { return false }
}

function sameFile(a: Stats, b?: Stats): boolean {
  return !!b && b.isFile() && b.nlink === 1 && a.dev === b.dev && a.ino === b.ino
}

export function createClaudeKey(root: string) {
  if (!isLocalAbsolutePath(root) || resolve(root) === parse(root).root) throw unavailable()
  const destination = join(root, 'claude-key.bin')
  let session: Buffer | null = null

  function clearSession() {
    session?.fill(0)
    session = null
  }

  function file(path = destination) {
    const st = checkedLocalStat(path, root)
    if (st && (!st.isFile() || st.nlink !== 1 || (process.getuid && st.uid !== process.getuid()))) throw unavailable()
    return st
  }

  // Serialize replacement and deletion. Never propagate an OS exception, which
  // may include the offending input or details of the user's keychain.
  function access<T>(fn: () => Promise<T>): Promise<T> {
    return serialized(destination, fn).catch(() => { throw unavailable() })
  }

  return {
    info(): { saved: boolean; secure: boolean; destination: string } {
      if (session || !canEncrypt()) return { saved: !!session, secure: false, destination: MEMORY }
      try {
        return { saved: !!file(), secure: true, destination }
      } catch { throw unavailable() }
    },
    get(): Promise<string | null> {
      return access(async () => {
        if (session) return session.toString('utf8')
        if (!canEncrypt()) return null
        const before = file()
        if (!before) return null
        const input = await fs.open(destination, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const st = await input.stat()
          if (!sameFile(before, st) || st.size < 1 || st.size > MAX_BYTES ||
              (process.platform !== 'win32' && (st.mode & 0o077))) throw unavailable()
          const bytes = Buffer.alloc(st.size)
          const { bytesRead } = await input.read(bytes, 0, bytes.length, 0)
          if (bytesRead !== st.size || !sameFile(st, file()) || !canEncrypt()) throw unavailable()
          const key = safeStorage.decryptString(bytes)
          if (!key) throw unavailable()
          return key
        } finally { await input.close() }
      })
    },
    set(key: string): Promise<void> {
      return access(async () => {
        if (typeof key !== 'string' || !key || Buffer.byteLength(key) > MAX_BYTES) throw unavailable()
        if (!canEncrypt()) {
          // An explicit replacement must not revive the previous billing
          // account on the next launch, even if the keyring is locked today.
          if (file()) await fs.unlink(destination)
          clearSession()
          session = Buffer.from(key, 'utf8')
          return
        }
        const sealed = safeStorage.encryptString(key)
        if (!Buffer.isBuffer(sealed) || !sealed.length || sealed.length > MAX_BYTES ||
            sealed.includes(key) || !canEncrypt()) throw unavailable()

        if (!checkedLocalStat(root)) await fs.mkdir(root, { recursive: true, mode: 0o700 })
        if (!checkedLocalStat(root)?.isDirectory()) throw unavailable()
        file()
        const tmp = destination + '.' + randomUUID() + '.tmp'
        const pending = await fs.open(tmp, 'wx', 0o600)
        try {
          const written = await pending.stat()
          try { await pending.writeFile(sealed) }
          finally { await pending.close() }
          if (!sameFile(written, file(tmp))) throw unavailable()
          file()
          await renameWithRetry(tmp, destination)
          clearSession()
        } catch {
          await pending.close().catch(() => {})
          if (file(tmp)) await fs.unlink(tmp)
          throw unavailable()
        }
      })
    },
    forget(): Promise<void> {
      return access(async () => {
        clearSession()
        if (file()) await fs.unlink(destination)
      })
    }
  }
}
