// Reel Editor. Local by default, with separate opt-ins for ChatGPT and the paid Claude API.
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { AgentEvent, AgentResult, AIError, EngineHost, ModelProvider, ProviderId, ProviderStatus, ScriptResult } from './types';
import { Prompts, defaultPromptsDir } from './prompts';
import { StyleStore } from './style';
import { plainDirectory } from './safety';
import { writeFileAtomic } from './project';
import { CodexCliProvider } from './providers/cli';
import { ClaudeProvider, CLAUDE_MODEL, CLAUDE_MODELS, isClaudeKey, verifyClaudeKey } from './providers/claude';
import { ReplayProvider } from './providers/replay';
import { detectCodex, CodexDetectOptions, LocalCodex } from './providers/localCodex';
import * as editor from './editor';

export * from './types';
export { readFirstCut, scoreHashes, scoreNames, type FirstCut, type ScoreName } from './firstCut';
export * from './project';
export { TOOLS, TOOL_NAMES, toolSchemas, executeTool, newToolState } from './tools';
export type { ToolContext, ToolDef } from './tools';
export { runAgent } from './agent';
export { Prompts } from './prompts';
export { StyleStore } from './style';
export { ClaudeProvider, CLAUDE_MODEL, CLAUDE_MODELS, isClaudeKey, verifyClaudeKey };
export { CodexCliProvider, codexModels, codexPrivacyArgs, privateCodexEnv } from './providers/cli';
export { ReplayProvider, RecordingProvider } from './providers/replay';
export { detectCodex, CODEX_MESSAGES } from './providers/localCodex';
export type { LocalCodex, CodexState, CodexDetectOptions } from './providers/localCodex';
export { cliEnv } from './safety';
export { pickTakes, formatForPicking, deterministicEdit } from './editor';
export type { ApplyNoteOptions } from './editor';
export { ATTACHMENT_REF, MAX_ATTACHMENTS_PER_NOTE, readAttachment, listAttachments, validateAttachments, placedAssets } from './attachments';
export type { AttachmentInfo } from './attachments';

export interface AISettings {
  active: ProviderId;
  /** Consent belongs to this app and its text-only policy. Never infer it from an older provider choice. */
  textOnlyConsent?: 1;
  /** Paid access is bound to the model confirmed in the native dialog. */
  claudeApiConsent?: 1;
  claudeModel?: string;
  replayFixture?: string;
}

export interface CreateAIOptions {
  host: EngineHost;
  settingsDir: string;
  dev?: boolean;
  localCodex?: CodexDetectOptions;
  claudeKey?: () => Promise<string | null>;
  claudeRequest?: typeof fetch;
  model?: (provider: 'codex' | 'claude') => string | undefined;
  /** A previously selected AI session became unavailable. Update any connection indicator. */
  onLocalFallback?: (status: ProviderStatus) => void;
  cliEnv?: () => NodeJS.ProcessEnv;
  tokenBudget?: number;
  promptsDir?: string;
  /** Injectable provider for replay tests and the developer CLI. Explicit null always means local. */
  providerOverride?: ModelProvider | null;
  finalRender?: boolean;
  maxSteps?: number;
}

export const CODEX_LABEL = 'ChatGPT (your Codex app)';
const local = (): ProviderStatus => ({ id: 'none', label: 'Local editing', connected: true });

export function createAI(opts: CreateAIOptions) {
  const env = (): NodeJS.ProcessEnv => opts.cliEnv?.() ?? process.env;
  const settingsFile = path.join(opts.settingsDir, 'ai-settings.json');
  const prompts = new Prompts(opts.promptsDir ?? defaultPromptsDir());
  const style = new StyleStore(() => opts.host.reelEditorRoot());
  const deps = (): editor.EditorDeps => ({ host: opts.host, prompts, style, finalRender: opts.finalRender, maxSteps: opts.maxSteps, tokenBudget: opts.tokenBudget });
  const locks = new Map<string, Promise<unknown>>();

  function exclusive<T>(dir: string, fn: () => Promise<T>): Promise<T> {
    const key = path.resolve(dir).toLowerCase();
    const prev = locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => withEditLock(dir, fn));
    const tail: Promise<unknown> = run.finally(() => { if (locks.get(key) === tail) locks.delete(key); })
      .catch(() => undefined);
    locks.set(key, tail);
    return run;
  }

  let consent = new AbortController();
  let settingsQueue: Promise<unknown> = Promise.resolve();
  // Only the initial read can restore a prior opt-in. After showing local mode
  // we may revoke a grant from disk, but only an explicit Connect can grant one.
  let authorized: 'codex-cli' | 'claude-api' | false | undefined;
  const claudeModel = () => opts.model?.('claude') ?? CLAUDE_MODEL;
  function claudeInfo(connected = false): ProviderStatus {
    return { id: 'claude-api', label: 'Claude (paid API)', connected, detail: claudeModel() };
  }
  async function readKey(): Promise<string | null> {
    if (!CLAUDE_MODELS.some(m => m.id === claudeModel())) return null;
    const key = await opts.claudeKey?.().catch(() => null);
    return isClaudeKey(key) ? key : null;
  }
  async function settings(): Promise<AISettings> {
    if (authorized === false && !opts.dev) return { active: 'none' };
    const session = consent.signal;
    await settingsQueue;
    let s: Partial<AISettings> | undefined;
    try { s = JSON.parse(await fsp.readFile(settingsFile, 'utf8')); }
    catch (e: any) {
      // A temporary read failure must not resurrect the old grant on restart.
      // A fresh installation has no file and needs no settings write.
      if (e?.code !== 'ENOENT' && authorized !== false) await disconnect(session, true);
    }
    if (session.aborted) return { active: 'none' };
    if (s?.textOnlyConsent === 1 && (authorized === undefined || authorized === s.active)) {
      if (s.active === 'codex-cli') {
        authorized = s.active;
        return { active: s.active, textOnlyConsent: 1 };
      }
      if (s.active === 'claude-api' && opts.claudeKey && s.claudeApiConsent === 1 && s.claudeModel === claudeModel()) {
        authorized = s.active;
        return { active: s.active, textOnlyConsent: 1, claudeApiConsent: 1, claudeModel: s.claudeModel };
      }
    }
    if (authorized) await disconnect(session, true);
    else authorized = false;
    if (opts.dev && typeof s?.replayFixture === 'string') {
      return { active: s.active === 'replay' ? 'replay' : 'none', replayFixture: s.replayFixture };
    }
    return { active: 'none' };
  }

  function saveSettings(s: AISettings): Promise<void> {
    const write = settingsQueue.then(async () => {
      try { await writeFileAtomic(settingsFile, JSON.stringify(s, null, 2), 0o600); }
      catch (error) {
        if (s.active !== 'none' || s.replayFixture) throw error;
        // A full disk can prevent atomic replacement. Removing just this app's
        // selection file also revokes the old opt-in without touching Codex.
        try { await fsp.unlink(settingsFile); }
        catch (e: any) {
          if (e?.code !== 'ENOENT') {
            throw new AIError('disconnect_failed', 'Local mode is on for this session. The setting could not be saved. Check folder permissions before reopening Reel Editor.');
          }
        }
      }
    });
    settingsQueue = write.catch(() => undefined);
    return write;
  }

  async function disconnect(session: AbortSignal, automatic = false): Promise<void> {
    if (session.aborted) return;
    authorized = false;
    consent.abort();
    consent = new AbortController();
    const write = saveSettings({ active: 'none' });
    if (automatic) {
      try { opts.onLocalFallback?.(local()); }
      catch { /* A closed window must not interrupt the local edit. */ }
    }
    await write;
  }

  async function checkSession(session: AbortSignal): Promise<LocalCodex> {
    const status = await detectCodex({ env: env(), ...opts.localCodex, settingsDir: opts.settingsDir });
    if (status.state !== 'ready' && authorized === 'codex-cli') await disconnect(session, true);
    return status;
  }

  async function codexStatus(): Promise<LocalCodex> {
    const session = consent.signal;
    await settings();
    return checkSession(session);
  }

  function codexInfo(v?: LocalCodex): ProviderStatus {
    return {
      id: 'codex-cli', label: CODEX_LABEL, connected: v?.state === 'ready',
      ...(v?.version ? { detail: v.version } : {}),
      ...(v?.reason ? { error: { code: `codex_${v.state}`, userMessage: v.reason } } : {}),
    };
  }

  function replayInfo(s: AISettings): ProviderStatus {
    return { id: 'replay', label: 'Replay (dev)', connected: !!s.replayFixture && fs.existsSync(s.replayFixture) };
  }

  async function active(): Promise<ProviderStatus> {
    const session = consent.signal;
    const s = await settings();
    if (s.active === 'codex-cli' && !session.aborted) {
      const v = await checkSession(session);
      if (!session.aborted && v.state === 'ready') return codexInfo(v);
    }
    if (s.active === 'claude-api' && !session.aborted) {
      const key = await readKey();
      if (key && !session.aborted) return claudeInfo(true);
      await disconnect(session, true);
    }
    if (s.active === 'replay' && replayInfo(s).connected) return replayInfo(s);
    return local();
  }

  async function modelProvider(signal?: AbortSignal, session: AbortSignal = consent.signal): Promise<ModelProvider | null> {
    if (signal?.aborted) throw new AIError('cancelled', 'Stopped.');
    if (opts.providerOverride !== undefined) return opts.providerOverride;
    if (session !== consent.signal || session.aborted) return null;
    const s = await settings();
    if (s.active === 'replay' && replayInfo(s).connected) return new ReplayProvider(s.replayFixture!);
    if (session.aborted) return null;
    let provider: ModelProvider;
    if (s.active === 'claude-api') {
      const key = await readKey();
      if (!key || session.aborted) {
        await disconnect(session, true);
        return null;
      }
      provider = new ClaudeProvider({ apiKey: key, consent: session, request: opts.claudeRequest, model: s.claudeModel });
    } else if (s.active === 'codex-cli') {
      const v = await checkSession(session);
      if (v.state !== 'ready' || !v.bin || session.aborted) return null;
      provider = new CodexCliProvider({ bin: v.bin, env: env(), settingsDir: opts.settingsDir, consent: session, model: opts.model?.('codex') });
    } else return null;
    return {
      id: provider.id, supportsImages: false, get model() { return provider.model; },
      async complete(request) {
        try { return await provider.complete(request); }
        catch (error) {
          // A lost session or a
          // failed service request ends the selection, unlike a user cancellation.
          if (!request.signal?.aborted && !(error instanceof AIError && error.code === 'cancelled')) {
            await disconnect(session, true);
          }
          throw error;
        }
      },
    };
  }

  return {
    /** Passive by design. Only an explicit check or the selected provider may launch Codex. */
    async providers(): Promise<ProviderStatus[]> {
      const s = await settings();
      return [local(), codexInfo(), ...(opts.claudeKey ? [claudeInfo()] : []), ...(opts.dev ? [replayInfo(s)] : [])];
    },
    active,
    codexStatus,
    async setActive(id: ProviderId): Promise<void> {
      const session = consent.signal;
      if (id === 'codex-cli' || id === 'claude-api') {
        if (id === 'codex-cli') {
          const v = await codexStatus();
          if (v.state !== 'ready' || !v.bin) throw new AIError('not_available', v.reason ?? 'Sign in with ChatGPT in Codex first.');
        } else if (!await readKey()) {
          throw new AIError('not_available', 'Connect an Anthropic API key first.');
        }
        if (session.aborted) throw new AIError('cancelled', 'Stopped.');
        await saveSettings({ active: id, textOnlyConsent: 1,
          ...(id === 'claude-api' ? { claudeApiConsent: 1, claudeModel: claudeModel() } : {}) });
        if (session.aborted) throw new AIError('cancelled', 'Stopped.');
        // Queued work submitted while local cannot inherit this new grant.
        consent.abort();
        consent = new AbortController();
        authorized = id;
        return;
      }
      if (id === 'replay' && opts.dev) {
        const s = await settings();
        if (!replayInfo(s).connected) throw new AIError('not_available', 'Choose a replay fixture first.');
        return saveSettings({ active: id, replayFixture: s.replayFixture });
      }
      if (id !== 'none') throw new AIError('not_available', 'That option is not available.');
      return disconnect(session);
    },
    async setReplayFixture(file: string | null): Promise<void> {
      if (!opts.dev) throw new AIError('not_available', 'Replay is available in development only.');
      await saveSettings({ active: 'none', replayFixture: file ?? undefined });
      authorized = false;
    },
    async testConnection(signal?: AbortSignal): Promise<{ provider: ProviderId | 'fake'; model?: string; reply: string }> {
      const session = consent.signal;
      const p = await modelProvider(signal, session);
      if (!p) throw new AIError('no_ai', 'Choose an AI provider in Settings to test a connection.');
      if (p.id === 'claude-api') {
        const key = await readKey();
        if (!key || session.aborted) throw new AIError('no_ai', 'Reconnect Claude in Settings.');
        try { await verifyClaudeKey(key, signal ? AbortSignal.any([signal, session]) : session, opts.claudeRequest, p.model); }
        catch (error) {
          if (!signal?.aborted) await disconnect(session, true);
          throw error;
        }
        return { provider: p.id, model: p.model, reply: 'OK' };
      }
      const r = await p.complete({ system: 'Reply with the JSON object {"status":"OK"}.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Check connection.' }] }], tools: [], jsonOnly: true, signal });
      return { provider: p.id, model: p.model, reply: r.text.trim() };
    },
    /** Capture before file copying or other asynchronous work. A later connection cannot inherit this job. */
    captureSession: (): AbortSignal => consent.signal,
    async firstEdit(projectDir: string, onEvent: (e: AgentEvent) => void, signal?: AbortSignal, session: AbortSignal = consent.signal): Promise<AgentResult & { notice?: any; aiEdited?: boolean }> {
      return exclusive(projectDir, async () => {
        const provider = await modelProvider(signal, session);
        const result = await editor.firstEdit({ ...deps(), visualSession:session }, provider, projectDir, onEvent, signal);
        return { ...result, aiEdited: !!provider && !result.notice && !session.aborted };
      });
    },
    async applyNote(projectDir: string, note: string, onEvent: (e: AgentEvent) => void, signal?: AbortSignal, opts?: editor.ApplyNoteOptions, session: AbortSignal = consent.signal): Promise<AgentResult> {
      const localOnly = /^\s*(?:local|offline)\s*:\s*/i.exec(note);
      return exclusive(projectDir, async () => editor.applyNote(deps(), localOnly ? null : await modelProvider(signal, session),
        projectDir, localOnly ? note.slice(localOnly[0].length) : note, onEvent, signal, opts));
    },
    async writeScript(idea: string, onEvent: (e: AgentEvent) => void, signal?: AbortSignal): Promise<ScriptResult> {
      return editor.writeScript(deps(), await modelProvider(signal), idea, onEvent, signal);
    },
    async styleRules() { return style.list(); },
    async removeStyleRule(id: string) { return style.remove(id); },
    /** The user said Yes to a proposed rule (AgentResult.styleSuggestions). Returns the saved rule. */
    async addStyleRule(text: string) { return (await style.add(text)).rule; },
  };
}

export type ReelEditorAI = ReturnType<typeof createAI>;

const LOCK_STALE_MS = 3 * 60 * 60 * 1000;

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; }
}

/** <project>/work/.ai-edit.lock holds {pid, at}. Another LIVE process holding it = AIError busy; a
 * dead or 3-hour-old holder is taken over. */
export async function withEditLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  if (!plainDirectory(dir, 'work', 'assets') || !plainDirectory(dir, 'versions')) {
    throw new AIError('unsafe_project', 'The project’s work, assets and versions folders must be local folders inside this project.');
  }
  const lock = path.join(dir, 'work', '.ai-edit.lock');
  await fsp.mkdir(path.dirname(lock), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const fh = await fsp.open(lock, 'wx');
      await fh.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }));
      await fh.close();
      break;
    } catch (e: any) {
      if (e?.code !== 'EEXIST' || attempt > 0) {
        if (e?.code === 'EEXIST') throw new AIError('busy', 'This video is being edited somewhere else right now. Try again when that finishes.');
        throw e;
      }
      let held: { pid?: number; at?: number } = {};
      try { held = JSON.parse(await fsp.readFile(lock, 'utf8')); } catch { /* unreadable = stale */ }
      const live = held.pid && held.pid !== process.pid && alive(held.pid) && Date.now() - (held.at ?? 0) < LOCK_STALE_MS;
      if (live) throw new AIError('busy', 'This video is being edited somewhere else right now. Try again when that finishes.');
      await fsp.rm(lock, { force: true });
    }
  }
  try { return await fn(); } finally { await fsp.rm(lock, { force: true }).catch(() => undefined); }
}
export { PythonEngineHost, defaultRoot } from './engineHost';
