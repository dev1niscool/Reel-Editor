import { describe, it, expect } from 'vitest';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { createAI, loadProject, saveProject } from '../src';
import { planFastNote } from '../src/fastnote';
import { FakeHost, ScriptedModel, call, makeProject, tmpDir } from './helpers';

async function setup() {
  const { root, dir } = await makeProject();
  await fsp.writeFile(path.join(root, 'Library', 'Music', 'gentle.mp3'), 'x');
  const p = await loadProject(dir);
  p.music = { ...p.music, enabled: true, track: 'Library/Music/gentle.mp3', level: 'under-voice' };
  await saveProject(dir, p);
  return { root, dir, host: new FakeHost(root), settingsDir: tmpDir('settings ') };
}

describe('fast notes (no model turns)', () => {
  it('recognises only unambiguous whole-video notes', async () => {
    const { dir } = await setup();
    const p = await loadProject(dir);
    const kind = (n: string) => planFastNote(n, p)?.kind ?? null;
    expect(kind('make the captions smaller')).toBe('captions-smaller');
    expect(kind('Captions are too big!')).toBe('captions-smaller');
    expect(kind('bigger subtitles please')).toBe('captions-bigger');
    expect(kind('move the captions up')).toBe('captions-up');
    expect(kind('no captions')).toBe('captions-off');
    expect(kind('the music is too loud')).toBe('music-quieter');
    expect(kind('quieter music')).toBe('music-quieter');
    expect(kind('remove the music')).toBe('music-off');
    // a place in the video, two requests, a lasting preference, a question, other subjects: the AI
    for (const n of ['the music is too loud at the start', 'make the captions smaller and the music quieter',
      'always use smaller captions', 'captions smaller when I say twenty bucks', 'can the music be quieter?',
      'different music', 'add a picture of my dog', 'cut the part where I say B-flat', 'make it better',
      'captions say Oregon but I said Oregano']) expect(kind(n)).toBeNull();
    // At the limit the editor explains locally, without requesting the model.
    p.captions.style = { ...(p.captions.style as any), size: 80 };
    expect(planFastNote('smaller captions', p)).toMatchObject({ kind: 'unchanged', calls: [] });
    p.music.level = 'quiet';
    expect(planFastNote('quieter music', p)).toMatchObject({ kind: 'unchanged', calls: [] });
  });

  it('"lower case captions" means the letters, so the movement shortcut does not run', async () => {
    const { dir } = await setup();
    expect(planFastNote('make the captions lower case', await loadProject(dir))).toBeNull();
  });

  it('applies a simple note with one direct change and one final render, no model', async () => {
    const { dir, host, settingsDir } = await setup();
    const model = new ScriptedModel([new Error('the model must not be called for a fast note')]);
    const ai = createAI({ host, settingsDir, providerOverride: model });
    const size = Number((await loadProject(dir)).captions.style.size) || 105;
    const events: any[] = [];
    const r: any = await ai.applyNote(dir, 'make the captions smaller', (e) => events.push(e));
    expect(model.requests).toHaveLength(0);
    expect(r.fast).toBe('captions-smaller');
    expect(r.summary).toBe('I made the captions a bit smaller.');
    expect(r.changed).toEqual(['captions']);
    expect(Number((await loadProject(dir)).captions.style.size)).toBeLessThan(size);
    expect(host.calls.filter((c) => c.command === 'render').map((c) => c.args.includes('--draft'))).toEqual([false]);
    expect(events.some((e) => e.type === 'status' && e.phase === 'final')).toBe(true);
    // the reply goes out BEFORE the render that makes it true (the app shows it at once)
    const reply = events.findIndex((e) => e.type === 'reply');
    expect(events[reply]).toEqual({ type: 'reply', text: 'I made the captions a bit smaller.' });
    expect(reply).toBeLessThan(events.findIndex((e) => e.type === 'render'));
    expect((await loadProject(dir)).notes).toEqual([expect.objectContaining({ text: 'make the captions smaller', applied: ['captions'] })]);
  });

  it('a note the fast path cannot express goes to the AI, with the project preloaded', async () => {
    const { dir, host, settingsDir } = await setup();
    const model = new ScriptedModel([
      { toolCalls: [call('set_music_automation', { automation: [{ fromWord: 'w0', toWord: 'w8', gainDb: -6 }] }), call('render_draft')] },
      { toolCalls: [call('finish', { summary_for_user: 'I turned the music down at the start.' })] },
    ]);
    const ai = createAI({ host, settingsDir, providerOverride: model });
    const r: any = await ai.applyNote(dir, 'the music is too loud at the start', () => undefined);
    expect(r.fast).toBeUndefined();
    expect((model.requests[0].messages[0] as any).content[0].text).toMatch(/result of get_project/);
    // only the music changed, which a preview cannot show: no draft, just the final render
    expect(host.calls.filter((c) => c.command === 'render').map((c) => c.args.includes('--draft'))).toEqual([false]);
  });
});

describe('CLI reply parsing', () => {
  it('takes the last object with tool calls when the model sketches a draft first', async () => {
    const { parseProtocolReply } = await import('../src/providers/cli');
    const reply = 'Plan:\n```json\n{"keep": [{"from": "w1"}]}\n```\nActually, here it is.\n{"thought":"go","tool_calls":[{"name":"set_cut","arguments":{"keep":[]}}]}';
    expect(parseProtocolReply(reply).toolCalls.map((c) => c.name)).toEqual(['set_cut']);
    const broken = '{"tool_calls": [ oops }\n{"thought":"x","tool_calls":[{"name":"finish","arguments":{"summary_for_user":"a {brace} \\"q\\""}}]}';
    expect(parseProtocolReply(broken).toolCalls[0].args).toEqual({ summary_for_user: 'a {brace} "q"' });
  });
});
