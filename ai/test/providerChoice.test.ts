import { describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAI, CLAUDE_MODELS, CLAUDE_MODEL } from '../src';
import { FakeHost, makeProject, tmpDir } from './helpers';

function setup() {
  const settingsDir = tmpDir();
  const file = join(settingsDir, 'ai-settings.json');
  const state = { model:CLAUDE_MODEL as string, key: 'sk-ant-api03-' + 'synthetic-test-fixture'.repeat(3) as string|null };
  const request = vi.fn(async (_url: string|URL|Request, init?: RequestInit) => {
    if (init?.method === 'GET') return Response.json({type:'model', id:state.model, lifecycle:'active'});
    return Response.json({type:'message', role:'assistant', model:state.model, stop_reason:'end_turn',
      content:[{type:'text', text:JSON.stringify({hook:'Fresh reply',script:'My script'})}]});
  });
  const open = () => createAI({
    host:new FakeHost(tmpDir()), settingsDir, claudeKey: async () => state.key, claudeRequest: request,
    model: () => state.model, localCodex:{bin: null}
  });
  return { ai:open(), file, request, state, open };
}

describe('choice of provider and model', () => {
  it('requires separate consent, keeps the key out of preferences and does not bill startup or a connection test', async () => {
    const {ai, file, request, state, open} = setup();
    writeFileSync(file, JSON.stringify({active:'claude-api',textOnlyConsent:1}));
    expect((await ai.active()).id).toBe('none');
    await ai.setActive('claude-api');
    expect(readFileSync(file,'utf8')).not.toContain(state.key!);
    const next = open();
    expect((await next.active()).id).toBe('claude-api');
    await next.codexStatus();
    expect((await next.active()).id).toBe('claude-api');
    expect(request).not.toHaveBeenCalled();
    expect((await next.testConnection()).provider).toBe('claude-api');
    expect(request.mock.calls.map(c => c[1]?.method)).toEqual(['GET']);
    expect((await next.writeScript('My idea', () => {})).hook).toBe('Fresh reply');
    expect(request.mock.calls[1][1]?.method).toBe('POST');
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).model).toBe(CLAUDE_MODEL);
  });
  it('does not transfer consent to a different price or a missing credential', async () => {
    const {ai, request, state, open} = setup();
    await ai.setActive('claude-api');
    state.model = CLAUDE_MODELS[1].id;
    expect((await open().active()).id).toBe('none');
    await ai.setActive('claude-api');
    expect((await ai.active()).detail).toBe(state.model);
    state.key = null;
    expect((await ai.active()).id).toBe('none');
    await expect(ai.setActive('claude-api')).rejects.toMatchObject({code:'not_available'});
    expect(request).not.toHaveBeenCalled();
  });
  it('does not silently retry paid requests or substitute an account', async () => {
    const {ai,request,open} = setup();
    await ai.setActive('claude-api');
    request.mockResolvedValueOnce(new Response(null,{status:429}));
    await expect(ai.writeScript('My idea', () => {})).rejects.toMatchObject({code:'claude_limited'});
    expect((await open().active()).id).toBe('none');
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('keeps an import local when a paid model is enabled during the file copy', async () => {
    const {ai, request} = setup();
    const queued = ai.captureSession();
    const {dir} = await makeProject();
    await ai.setActive('claude-api');
    expect((await ai.firstEdit(dir, () => {}, undefined, queued)).aiEdited).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
  it('cancels in-flight paid work at disconnect', async () => {
    const {ai,request} = setup();
    await ai.setActive('claude-api');
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve });
    request.mockImplementationOnce(async (_url,init) => new Promise<Response>((_,reject) => {
      init!.signal!.addEventListener('abort', () => reject(Error('cancelled')));
      started();
    }));
    const work = expect(ai.writeScript('My idea', () => {})).rejects.toMatchObject({code:'cancelled'});
    await ready;
    await ai.setActive('none');
    await work;
    expect(request).toHaveBeenCalledTimes(1);
  });
});
