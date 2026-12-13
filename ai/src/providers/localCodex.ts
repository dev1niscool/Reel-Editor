// Use only the app's verified executable. User and shell paths are never searched.
import * as path from 'node:path';
import { authMethod, privateCodexEnv, runProcess, statusArgs, type RunResult } from './cli';

export type Runner = (cmd: string, args: string[], options?: { timeoutMs?: number }) => Promise<RunResult>;
export type CodexState = 'missing' | 'broken' | 'signed_out' | 'ready';

export interface LocalCodex {
  state: CodexState;
  installed: boolean;
  signedIn: boolean;
  /** Absolute path to the managed binary. */
  bin?: string;
  version?: string;
  /** how it is signed in: "chatgpt" or "api_key". Never the key, never the account. */
  authMethod?: 'chatgpt' | 'api_key';
  reason?: string;
}

export interface CodexDetectOptions {
  run?: Runner;
  /** Resolve on every check so installing or removing the managed binary takes effect immediately. */
  bin?: string | null | (() => string | null);
  settingsDir?: string;
  env?: NodeJS.ProcessEnv;
}

const RUN_TIMEOUT_MS = 15_000;

export const CODEX_MESSAGES = {
  missing: 'We could not find the Codex app on this computer.',
  broken: 'We found the Codex app, but it did not start. Try installing it again.',
  signed_out: 'Your Codex app is not signed in yet.',
  api: 'Codex is using an API key. Sign in to Codex with ChatGPT to use your plan. Reel Editor does not use API keys.',
  unknown: 'We could not tell if your Codex app is signed in. Click Check again.',
  slow: 'Your Codex app took too long to answer. Click Check again.',
} as const;

/** Installed = `codex --version` exits 0. Signed in = `codex login status` exits 0 and says "Logged in". */
export async function detectCodex(o: CodexDetectOptions = {}): Promise<LocalCodex> {
  const broken = { state: 'broken', installed: false, signedIn: false, reason: CODEX_MESSAGES.broken } as const;
  let bin: string | null | undefined;
  try { bin = typeof o.bin === 'function' ? o.bin() : o.bin; } catch { return broken; }
  if (!bin || !path.isAbsolute(bin)) return { state: 'missing', installed: false, signedIn: false, reason: CODEX_MESSAGES.missing };

  const run: Runner = o.run ?? (async (cmd, args, ro) => {
    const env = await privateCodexEnv(o.settingsDir, o.env);
    return runProcess(cmd, args, '', { cwd: env.CODEX_HOME, timeoutMs: ro?.timeoutMs ?? RUN_TIMEOUT_MS, env });
  });

  let version: string | undefined;
  try {
    const v = await run(bin, ['--version'], { timeoutMs: RUN_TIMEOUT_MS });
    if (v.code !== 0) return { state: 'broken', installed: false, signedIn: false, bin, reason: CODEX_MESSAGES.broken };
    version = (v.stdout.match(/\d+\.\d+(?:\.\d+)?/) ?? [])[0];
  } catch {
    return { state: 'broken', installed: false, signedIn: false, bin, reason: CODEX_MESSAGES.broken };
  }

  const base = { installed: true, bin, ...(version ? { version } : {}) };
  let a: { code: number | null; stdout: string; stderr: string };
  try {
    a = await run(bin, statusArgs(), { timeoutMs: RUN_TIMEOUT_MS });
  } catch (e: any) {
    const slow = e?.code === 'cli_timeout';
    return { ...base, state: 'signed_out', signedIn: false, reason: slow ? CODEX_MESSAGES.slow : CODEX_MESSAGES.unknown };
  }
  const method = authMethod(a);
  if (method === 'chatgpt') return { ...base, state: 'ready', signedIn: true, authMethod: method };
  if (method === 'api_key') return { ...base, state: 'signed_out', signedIn: false, authMethod: method, reason: CODEX_MESSAGES.api };
  const signedOut = a.code === 1 || /not logged in|logged out/i.test(`${a.stdout}\n${a.stderr}`);
  return { ...base, state: 'signed_out', signedIn: false, reason: signedOut ? CODEX_MESSAGES.signed_out : CODEX_MESSAGES.unknown };
}
