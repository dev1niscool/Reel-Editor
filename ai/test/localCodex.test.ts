import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { cliEnv, CodexCliProvider, createAI, detectCodex } from '../src';
import type { Runner } from '../src/providers/localCodex';
import { FakeHost, tmpDir } from './helpers';

// Built in pieces so no key-like string sits in the source.
const KEY_TAIL = ['sk-proj-', 'ab12', '****', 'wxyz'].join('');

/** A fake `codex`: --version answer + login status answer (or a thrown error). */
function cli(o: { version?: { code: number; stdout: string } | Error; status?: { code: number; stdout: string; stderr?: string } | Error }): Runner & { calls: string[][] } {
  const calls: string[][] = [];
  const run = (async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    const a = args[0] === '--version' ? (o.version ?? { code: 0, stdout: 'codex-cli 0.164.0\n' }) : (o.status ?? { code: 0, stdout: 'Logged in using ChatGPT\n' });
    if (a instanceof Error) throw a;
    return { code: a.code, stdout: a.stdout, stderr: (a as { stderr?: string }).stderr ?? '' };
  }) as Runner & { calls: string[][] };
  run.calls = calls;
  return run;
}

describe('selecting the managed executable', () => {
  it('never searches PATH, global package folders or a working directory', async () => {
    const run = cli({});
    for (const bin of [undefined, null, 'codex', './bin/codex', 'powershell.exe']) {
      const status = await detectCodex({ run, bin, env: { PATH: '/bin', HOME: '/test' } });
      expect(status.state).toBe('missing');
    }
    expect(run.calls).toEqual([]);
  });

  it('uses the current installed binary each time with no fallback after removal', async () => {
    let bin: string | null = null;
    const run = cli({});
    const ai = createAI({ host: new FakeHost(tmpDir()), settingsDir: tmpDir(), localCodex: { run, bin: () => bin } });
    expect((await ai.codexStatus()).state).toBe('missing');
    bin = path.resolve('tools with spaces', 'codex');
    expect((await ai.codexStatus()).state).toBe('ready');
    bin = null;
    expect((await ai.codexStatus()).state).toBe('missing');
    expect(run.calls.map(call => call[0])).toEqual([path.resolve('tools with spaces', 'codex'), path.resolve('tools with spaces', 'codex')]);
  });

  it('does not invoke a managed binary if a checksum check fails', async () => {
    const run = cli({});
    const ai = createAI({ host: new FakeHost(tmpDir()), settingsDir: tmpDir(), localCodex: { run, bin: () => { throw Error('checksum'); } } });
    expect((await ai.codexStatus()).state).toBe('broken');
    expect(run.calls).toHaveLength(0);
  });
});

describe('asking the Codex app if it is signed in', () => {
  it('ready: "Logged in using ChatGPT", version kept', async () => {
    expect(await detectCodex({ bin: '/x/codex', run: cli({}) })).toMatchObject({ state: 'ready', signedIn: true, installed: true, version: '0.164.0', authMethod: 'chatgpt' });
  });

  it('signed out: "Not logged in", exit 1 (measured on 0.164.0)', async () => {
    expect(await detectCodex({ bin: '/x/codex', run: cli({ status: { code: 1, stdout: 'Not logged in\n' } }) }))
      .toMatchObject({ state: 'signed_out', signedIn: false, reason: 'Your Codex app is not signed in yet.' });
  });

  it('an API-key sign-in is rejected, but no part of the key survives the parse', async () => {
    const r = await detectCodex({ bin: '/x/codex', run: cli({ status: { code: 0, stdout: `Logged in using an API key - ${KEY_TAIL}\n` } }) });
    expect(r).toMatchObject({ state: 'signed_out', authMethod: 'api_key', signedIn: false });
    expect(JSON.stringify(r)).not.toContain(KEY_TAIL);
  });

  it('missing, broken, slow', async () => {
    expect(await detectCodex({ bin: null })).toMatchObject({ state: 'missing', reason: 'We could not find the Codex app on this computer.' });
    expect(await detectCodex({ bin: '/x/codex', run: cli({ version: { code: 2, stdout: '' } }) })).toMatchObject({ state: 'broken' });
    expect(await detectCodex({ bin: '/x/codex', run: cli({ version: new Error('ENOENT') }) })).toMatchObject({ state: 'broken' });
    expect(await detectCodex({ bin: '/x/codex', run: cli({ status: Object.assign(new Error('slow'), { code: 'cli_timeout' }) }) }))
      .toMatchObject({ state: 'signed_out', reason: 'Your Codex app took too long to answer. Click Check again.' });
  });

  it('runs only --version and login status (never reads ~/.codex, never starts a session)', async () => {
    const run = cli({});
    await detectCodex({ bin: '/x/codex', run });
    expect(run.calls.map(args => args.slice(0,3))).toEqual([['/x/codex', '--version'], ['/x/codex', 'login', 'status']]);
    expect(run.calls[1]).toContain('analytics.enabled=false');
  });
});

describe('the environment the person\'s own apps get', () => {
  it('no ANTHROPIC_* or OPENAI_* variable, only runtime essentials kept', () => {
    const env = cliEnv({ PATH: '/bin', OPENAI_API_KEY: 'x', openai_base_url: 'y', ANTHROPIC_API_KEY: 'z', CODEX_HOME: '/c', CLAUDE_CONFIG_DIR: '/d' });
    expect(env).toEqual({ PATH: '/bin', CODEX_HOME: '/c' });
  });
});

describe('ChatGPT (your Codex app) as the AI editor', () => {
  const ai = (o: { run?: Runner; bin?: string | null; settingsDir?: string } = {}) =>
    createAI({ host: new FakeHost(tmpDir()), settingsDir: o.settingsDir ?? tmpDir(), localCodex: { bin: o.bin === undefined ? '/x/codex' : o.bin, run: o.run ?? cli({}) } });

  it('a passive listing does not reveal sign-in details', async () => {
    const st = (await ai().providers()).find((p) => p.id === 'codex-cli')!;
    expect(st).toEqual({ id: 'codex-cli', connected: false, label: 'ChatGPT (your Codex app)' });
    const ready = ai();
    await ready.setActive('codex-cli');
    expect(await ready.active()).toMatchObject({ connected: true, detail: '0.164.0' });
  });

  it('never chosen on its own: only setActive turns it on, and only when ready', async () => {
    const a = ai();
    expect((await a.active()).id).toBe('none');
    await a.setActive('codex-cli');
    expect((await a.active()).id).toBe('codex-cli');
    await expect(ai({ run: cli({ status: { code: 1, stdout: 'Not logged in' } }) }).setActive('codex-cli')).rejects.toMatchObject({ code: 'not_available', message: 'Your Codex app is not signed in yet.' });
  });

  it('edits run the binary the app found, with --ignore-user-config, read-only and ephemeral', () => {
    const p = new CodexCliProvider({ bin: 'C:\\Users\\Pat Q\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe' });
    const args = p.args(['-i', 'a.png'], 'out.txt');
    expect(args.slice(0, 8)).toEqual(['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral', '--color', 'never', '--ignore-user-config']);
    expect(args).toContain('-o');
    expect(args.at(-1)).toBe('-');
    expect(args).not.toContain('-i');
  });
});

it('never deletes sessions or registration data left by another app', async () => {
  const dir = tmpDir();
  const files = ['chatgpt-credentials.bin', 'chatgpt-credentials.json', 'chatgpt-account.json', 'chatgpt-host.json'];
  for (const f of files) fs.writeFileSync(path.join(dir, f), 'opaque');
  fs.writeFileSync(path.join(dir, 'ai-settings.json'), JSON.stringify({ active: 'chatgpt', claudeModel: 'x' }));
  const ai = createAI({ host: new FakeHost(tmpDir()), settingsDir: dir, localCodex: { bin: null } });
  expect((await ai.active()).id).toBe('none');
  await ai.providers();
  for (const f of files) expect(fs.readFileSync(path.join(dir, f), 'utf8')).toBe('opaque');
});
