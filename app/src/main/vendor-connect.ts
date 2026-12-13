import type { VendorInfo, VendorStep } from '../shared/api'

export interface CliStatus {
  state: VendorInfo['state']
  bin?: string
  version?: string
  reason?: string
}
type LoginResult = { code: number | null; portBusy?: boolean; aborted?: boolean }

interface Dependencies {
  status(): Promise<CliStatus>
  consent(): Promise<boolean>
  login(bin: string, signal: AbortSignal): Promise<LoginResult>
  select(): Promise<void>
  emit(info: VendorInfo): void
  loginTimeoutMs?: number
}

/** The system browser and Codex handle authentication. These are the only fields the page sees. */
function info(st: CliStatus, step: VendorStep = 'idle', extra: Partial<VendorInfo> = {}): VendorInfo {
  return {
    vendor: 'chatgpt', state: st.state, step,
    ...(st.version ? { version: st.version } : {}),
    ...extra
  }
}

export function createVendorConnect(d: Dependencies) {
  let run: Promise<VendorInfo> | undefined
  let latest: VendorInfo | undefined
  let login: AbortController | undefined
  let cancelled = false
  let restart = false
  const emit = (i: VendorInfo) => {
    latest = i
    d.emit(i)
    return i
  }
  async function flow() {
    let st = await d.status()
    const canceled = () => emit(info(st, 'idle', { problem: 'cancelled' }))
    const fail = (problem: VendorInfo['problem'], message: string) => emit(info(st, 'failed', { problem, message }))
    if (st.state === 'missing' || st.state === 'broken') return fail('missing', 'Install the verified copy of Codex first.')
    if (cancelled || !await d.consent() || cancelled) return canceled()
    while (st.state === 'signed_out') {
      if (!st.bin) return fail('missing', 'Install the verified copy of Codex first.')
      restart = false
      const task = new AbortController()
      login = task
      emit(info(st, 'signing_in'))
      const timer = setTimeout(() => task.abort(), d.loginTimeoutMs ?? 10 * 60_000)
      let r: LoginResult
      try {
        r = await d.login(st.bin, task.signal)
      } finally {
        login = undefined
        clearTimeout(timer)
      }
      if (cancelled) return canceled()
      if (restart) continue
      if (task.signal.aborted || r.aborted) return fail('sign_in_timeout', 'Sign-in timed out. Try again when ready.')
      if (r.portBusy) return fail('port_busy', 'Another ChatGPT sign-in is open. Close it and try again.')
      if (r.code !== 0) return fail('sign_in_failed', 'Sign-in did not finish. Please try again.')
      emit(info(st, 'checking'))
      st = await d.status()
      if (st.state !== 'ready') return fail('sign_in_failed', 'Sign in using ChatGPT to use your subscription.')
    }
    if (cancelled) return canceled()
    if (st.state !== 'ready') return fail('sign_in_failed', 'Codex is unavailable. You can keep editing locally.')
    await d.select()
    return emit(info(st, 'done'))
  }
  return {
    async status() { return run && latest ? latest : info(await d.status()) },
    connect() {
      if (run) return run
      cancelled = false
      latest = undefined
      run = flow().finally(() => { run = undefined })
      return run
    },
    cancel() { cancelled = true; login?.abort() },
    signInAgain() {
      if (!login || cancelled) return
      restart = true
      login.abort()
    },
    running() { return !!run }
  }
}
export type VendorConnect = ReturnType<typeof createVendorConnect>
