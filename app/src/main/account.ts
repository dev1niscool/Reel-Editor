import { spawn } from 'node:child_process'
import { codexPrivacyArgs, privateCodexEnv } from '@reeleditor/ai'
import { killTree } from './proctree'

/** The official CLI and the user's system browser own the entire OAuth flow.
 * Drain both pipes without keeping URLs, codes, tokens or error output. */
export async function runAccount(
  bin: string, action: 'login' | 'logout', settingsDir: string, signal: AbortSignal
): Promise<{ code: number | null; portBusy: boolean; aborted: boolean }> {
  const env = await privateCodexEnv(settingsDir, process.env)
  signal.throwIfAborted()
  return new Promise(resolve => {
    let portBusy = false
    const child = spawn(bin, [action, ...codexPrivacyArgs()], {
      cwd: env.CODEX_HOME, env, stdio: ['ignore','pipe','pipe'], shell: false,
      windowsHide: true, detached: process.platform !== 'win32'
    })
    const inspect = (data: Buffer) => {
      if (/address already in use|port (?:1455 )?(?:is )?(?:already )?in use|EADDRINUSE/i.test(data.toString())) portBusy = true
    }
    child.stderr.on('data', inspect)
    child.stdout.on('data', inspect)
    const abort = () => { if (child.pid) void killTree(child.pid) }
    signal.addEventListener('abort', abort, {once:true})
    const finish = (code: number | null) => {
      signal.removeEventListener('abort', abort)
      resolve({code,portBusy,aborted:signal.aborted})
    }
    child.once('error', () => finish(null))
    child.once('close', finish)
  })
}
