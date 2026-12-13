// Public metadata only. Installs always happen outside the application.
import { dirname } from 'node:path'
import { promises as fs } from 'node:fs'
import { REPOSITORY } from '../shared/config'
import type { UpdateNotice, UpdateStatus } from '../shared/api'
import { readJson, serialized, writeJson } from './store'

export const LATEST_URL = 'https://api.github.com/repos/dev1niscool/Reel-Editor/releases/latest'
const DAY = 24 * 60 * 60 * 1000
const RELEASE = /^v?(\d{1,8})\.(\d{1,8})\.(\d{1,8})$/
const page = (version: string) => REPOSITORY + '/releases/tag/v' + version

export function allowedReleaseUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const name = url.slice(page('').length)
  return RELEASE.test(name) && !name.startsWith('v') && url === page(name) ? url : null
}

export function isNewer(version: string, current: string): boolean {
  const next = RELEASE.exec(version)
  const [installed, prerelease] = current.split('-', 2)
  const prior = RELEASE.exec(installed)
  if (!next || !prior) return false
  for (const i of [1, 2, 3]) {
    if (+next[i] !== +prior[i]) return +next[i] > +prior[i]
  }
  return !!prerelease
}

interface Preferences {
  githubReleases?: boolean
  checkedAt?: number
  newest?: string
  dismissed?: string
}
interface Dependencies {
  path: string
  version: string
  request: typeof fetch
  now: () => number
  openExternal: (url: string) => Promise<void>
  send: (notice: UpdateNotice | null) => void
}

export function createUpdateService(d: Dependencies) {
  let running: Promise<UpdateStatus> | undefined
  let interval: ReturnType<typeof setInterval> | undefined
  let first: ReturnType<typeof setTimeout> | undefined
  let abort: AbortController | undefined
  let error: string | null = null
  let manual = false

  const read = async (): Promise<Preferences> => (await readJson<Preferences>(d.path, {})) || {}
  const save = (patch: Partial<Preferences>) => serialized(d.path, async () => {
    await fs.mkdir(dirname(d.path), { recursive: true })
    await writeJson(d.path, { ...await read(), ...patch })
  })

  async function status(): Promise<UpdateStatus> {
    const state = await read()
    const enabled = state.githubReleases === true
    const v = state.newest
    const show = (enabled || manual) && typeof v === 'string' && isNewer(v, d.version) && v !== state.dismissed
    return {
      enabled, error,
      checkedAt: typeof state.checkedAt === 'number' ? state.checkedAt : null,
      notice: show && v ? { version: v, url: page(v) } : null
    }
  }
  async function notify(): Promise<UpdateStatus> {
    const s = await status()
    d.send(s.notice)
    return s
  }
  async function request(force: boolean): Promise<UpdateStatus> {
    const { enabled, checkedAt } = await status()
    const since = checkedAt === null ? DAY : d.now() - checkedAt
    if (!force && (!enabled || (since >= 0 && since < DAY))) return status()
    manual = force
    error = null
    const ctrl = new AbortController()
    abort = ctrl
    try {
      const res = await d.request(LATEST_URL, {
        credentials: 'omit', redirect: 'error', signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(10_000)]),
        headers: { 'User-Agent': 'ReelEditor', Accept: 'application/vnd.github+json' }
      })
      if (res.status === 404) {
        error = 'There are no published releases on GitHub yet.'
      } else {
        if (!res.ok) throw new Error('GitHub unavailable')
        const data = await res.json() as { tag_name?: unknown; draft?: boolean; prerelease?: boolean }
        if (typeof data?.tag_name !== 'string' || !RELEASE.test(data.tag_name) || data.draft || data.prerelease) {
          throw new Error('Unrecognized release')
        }
        if (ctrl.signal.aborted) return status()
        const newest = data.tag_name.replace(/^v/, '')
        await save({ newest, ...(force ? { dismissed: undefined } : {}) })
      }
    } catch {
      if (!ctrl.signal.aborted) error = 'Could not check GitHub. Check your connection or try again later.'
    } finally {
      if (!ctrl.signal.aborted) await save({ checkedAt: d.now() })
      abort = undefined
    }
    return notify()
  }
  const run = (force: boolean) => running ??= request(force).finally(() => { running = undefined })
  const background = () => { void run(false).catch(() => {}) }
  return {
    status,
    refreshIfDue: () => run(false),
    check: () => run(true),
    async setEnabled(on: boolean): Promise<UpdateStatus> {
      if (!on) {
        manual = false
        abort?.abort()
        error = null
      }
      await save({ githubReleases: on === true })
      return on === true ? run(false) : notify()
    },
    async open(url: string): Promise<void> {
      if (!allowedReleaseUrl(url) || (await status()).notice?.url !== url)
        throw { code: 'NOT_ALLOWED', userMessage: 'That is not the current release page.' }
      await d.openExternal(url)
    },
    async dismiss(version: string): Promise<void> {
      if ((await status()).notice?.version === version) {
        await save({ dismissed: version })
        await notify()
      }
    },
    start() {
      if (first || interval) return
      first = setTimeout(background, 8_000)
      interval = setInterval(background, 60 * 60 * 1000)
    },
    stop() {
      clearTimeout(first)
      clearInterval(interval)
      abort?.abort()
    }
  }
}
