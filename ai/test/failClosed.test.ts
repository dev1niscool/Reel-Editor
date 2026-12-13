import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AIError, CodexCliProvider, createAI, type ProviderStatus } from '../src';
import * as project from '../src/project';
import { FakeHost, makeProject, tmpDir } from './helpers';

function session() {
  const settingsDir = tmpDir();
  const file = path.join(settingsDir, 'ai-settings.json');
  const status = { state: 'ready', probes: 0 };
  const onLocalFallback = vi.fn((_s: ProviderStatus) => {});
  const options = {
    host: new FakeHost(tmpDir()), settingsDir, onLocalFallback,
    localCodex: {
      bin: () => {
        status.probes++;
        return status.state === 'missing' ? null : path.resolve('test-only', 'codex');
      },
      run: async (_bin: string, args: string[]) => {
        if (status.state === 'broken') throw Error('unavailable');
        if (args.includes('--version')) return { code: 0, stdout: 'codex-cli 0.177.4', stderr: '' };
        const stdout = status.state === 'ready' ? 'Logged in using ChatGPT'
          : status.state === 'api' ? 'Logged in using an API key' : 'Not logged in';
        return { code: 0, stdout, stderr: '' };
      },
    },
  };
  const complete = vi.spyOn(CodexCliProvider.prototype, 'complete').mockResolvedValue({
    text: '{"hook":"A model reply","script":"A model script"}', toolCalls: [],
  });
  return { status, ai: createAI(options), options, file, complete, onLocalFallback };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('an unavailable Codex session stays disconnected until Connect is chosen again', () => {
  it.each(['missing', 'broken', 'signed_out', 'api'])('revokes access in memory and on disk when status becomes %s', async state => {
    const { ai, status, file, options, complete, onLocalFallback } = session();
    await ai.setActive('codex-cli');
    status.state = state;
    expect((await ai.active()).id).toBe('none');
    status.state = 'ready';
    const probes = status.probes;
    expect((await ai.writeScript('A test idea', () => {})).hook).not.toBe('A model reply');
    expect((await createAI(options).active()).id).toBe('none');
    expect(status.probes).toBe(probes);
    expect(complete).not.toHaveBeenCalled();
    expect(onLocalFallback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'none' }));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ active: 'none' });
    expect((await ai.codexStatus()).state).toBe('ready');
    expect((await ai.active()).id).toBe('none');
    await ai.setActive('codex-cli');
    expect((await ai.writeScript('A test idea', () => {})).hook).toBe('A model reply');
    expect(complete).toHaveBeenCalledOnce();
  });

  it('also revokes on the request path when no active status was read', async () => {
    const { ai, status, complete, onLocalFallback } = session();
    await ai.setActive('codex-cli');
    status.state = 'missing';
    await ai.writeScript('A test idea', () => {});
    status.state = 'ready';
    await ai.writeScript('Another idea', () => {});
    expect(complete).not.toHaveBeenCalled();
    expect(onLocalFallback).toHaveBeenCalledOnce();
  });

  it.each(['codex_sign_in', 'cli_error', 'cli_timeout', 'cli_limited', 'codex_version'])('closes the selection on %s after a successful check', async code => {
    const { ai, options, complete, onLocalFallback } = session();
    await ai.setActive('codex-cli');
    complete.mockRejectedValueOnce(new AIError(code, 'Unavailable'));
    await expect(ai.writeScript('A test idea', () => {})).rejects.toMatchObject({ code });
    expect((await ai.active()).id).toBe('none');
    expect((await createAI(options).active()).id).toBe('none');
    expect(onLocalFallback).toHaveBeenCalledOnce();
    await ai.writeScript('Another idea', () => {});
    expect(complete).toHaveBeenCalledOnce();
  });

  it('does not turn a cancelled task into a disconnect', async () => {
    const { ai, complete, onLocalFallback } = session();
    await ai.setActive('codex-cli');
    complete.mockRejectedValueOnce(new AIError('cancelled', 'Stopped.'));
    await expect(ai.writeScript('A test idea', () => {})).rejects.toMatchObject({ code: 'cancelled' });
    expect((await ai.active()).id).toBe('codex-cli');
    expect(onLocalFallback).not.toHaveBeenCalled();
  });

  it('does not adopt a restored settings file while the app is showing local mode', async () => {
    const { ai, file, status, complete } = session();
    expect((await ai.active()).id).toBe('none');
    fs.writeFileSync(file, JSON.stringify({ active: 'codex-cli', textOnlyConsent: 1 }));
    await ai.writeScript('A test idea', () => {});
    expect(complete).not.toHaveBeenCalled();
    expect(status.probes).toBe(0);
  });

  it('revokes a prior grant when its selection file cannot be read at startup', async () => {
    const { ai, options, status } = session();
    await ai.setActive('codex-cli');
    const probes = status.probes;
    vi.spyOn(JSON, 'parse').mockImplementationOnce(() => { throw new SyntaxError('Incomplete selection'); });
    expect((await createAI(options).active()).id).toBe('none');
    expect((await createAI(options).active()).id).toBe('none');
    expect(status.probes).toBe(probes);
  });

  it('does not even probe a selected CLI for an explicit local-only note', async () => {
    const { ai, status, complete } = session();
    const { dir } = await makeProject();
    await ai.setActive('codex-cli');
    const probes = status.probes;
    await expect(ai.applyNote(dir, 'Local: an unfamiliar instruction', () => {})).rejects.toMatchObject({ code: 'offline_note' });
    expect((await ai.applyNote(dir, 'Offline: Rewrite my post', () => {})).changed).toEqual(['post']);
    expect(status.probes).toBe(probes);
    expect(complete).not.toHaveBeenCalled();
  });

  it('revokes only once across concurrent fallback checks', async () => {
    const { ai, status, onLocalFallback, options } = session();
    await ai.setActive('codex-cli');
    status.state = 'broken';
    await Promise.all([ai.active(), ai.active(), ai.codexStatus()]);
    status.state = 'ready';
    expect(onLocalFallback).toHaveBeenCalledOnce();
    expect((await createAI(options).active()).id).toBe('none');
  });

  it('removes the old consent file when an atomic settings replacement fails', async () => {
    const { ai, status, file, options } = session();
    await ai.setActive('codex-cli');
    vi.spyOn(project, 'writeFileAtomic').mockRejectedValueOnce(new Error('Could not write a temporary file'));
    status.state = 'missing';
    expect((await ai.active()).id).toBe('none');
    expect(fs.existsSync(file)).toBe(false);
    status.state = 'ready';
    expect((await createAI(options).active()).id).toBe('none');
  });

  it('a stale check cannot re-enable access after an automatic fallback', async () => {
    const { ai, status, options, onLocalFallback } = session();
    await ai.setActive('codex-cli');
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const run = vi.spyOn(options.localCodex, 'run').mockImplementationOnce(async () => {
      await pending;
      return { code: 0, stdout: 'codex-cli 0.177.4', stderr: '' };
    });
    const stale = ai.active();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    status.state = 'missing';
    expect((await ai.active()).id).toBe('none');
    status.state = 'ready';
    release();
    expect((await stale).id).toBe('none');
    expect((await ai.active()).id).toBe('none');
    expect(onLocalFallback).toHaveBeenCalledOnce();
  });

  it('does not send a note queued in local mode if the user later connects', async () => {
    const { ai, options, complete } = session();
    const { dir } = await makeProject();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const original = options.host.runEngine.bind(options.host);
    const gate = vi.spyOn(options.host, 'runEngine').mockImplementationOnce(async (...args) => {
      await pending;
      return original(...args);
    });
    const first = ai.firstEdit(dir, () => {});
    await vi.waitFor(() => expect(gate).toHaveBeenCalled());
    const note = ai.applyNote(dir, 'A private unrecognized request', () => {});
    await ai.setActive('codex-cli');
    release();
    await first;
    await expect(note).rejects.toMatchObject({ code: 'offline_note' });
    expect(complete).not.toHaveBeenCalled();
    expect((await ai.active()).id).toBe('codex-cli');
  });

  it('reports a local first edit after a failed provider check', async () => {
    const { ai, status, complete } = session();
    const { dir } = await makeProject();
    await ai.setActive('codex-cli');
    status.state = 'missing';
    expect(await ai.firstEdit(dir, () => {})).toMatchObject({ aiEdited: false });
    expect(complete).not.toHaveBeenCalled();
  });
});
