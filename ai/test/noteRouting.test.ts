import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createAI, loadProject, saveProject } from '../src';
import { FakeHost, ScriptedModel, call, makeProject, tinyPng, tmpDir } from './helpers';

const lines = ['We almost turned back.', 'The rain had soaked through both our jackets.', 'Then the clouds parted.', 'We had the whole coast to ourselves.'];
const ignore = () => {};

async function setup(connected = true, script: ConstructorParameters<typeof ScriptedModel>[0] = [], take = lines) {
  const { root, dir } = await makeProject({ lines: take });
  const host = new FakeHost(root, take);
  const model = new ScriptedModel(script);
  const ai = createAI({ host, settingsDir: tmpDir(), providerOverride: connected ? model : null });
  const apply = (note: string, attachments?: string[]) => ai.applyNote(dir, note, ignore, undefined, { attachments });
  return { ai, dir, root, model, host, apply };
}

describe('local note routing with a provider selected', () => {
  it('keeps repeated cuts and matching titles local without stacking copies or rendering again', async () => {
    const { dir, apply, model, host } = await setup();
    const note = 'Cut “The rain had soaked through both our jackets” and make the captions yellow.';
    expect((await apply(note)).changed.sort()).toEqual(['captions', 'cut']);
    expect(await apply(note)).toMatchObject({ version: 1, changed: [] });
    expect(await apply('Add title “Chasing daylight”')).toMatchObject({ version: 2, changed: ['broll'] });
    expect(await apply('Add title "Chasing daylight"')).toMatchObject({ version: 2, changed: [] });
    const p = await loadProject(dir);
    expect(p.broll).toHaveLength(1);
    expect(p.notes).toHaveLength(2);
    expect(p.captions.style.color).toBe('#FFD54A');
    expect(model.requests).toHaveLength(0);
    expect(host.calls.filter(c => c.command === 'render')).toHaveLength(2);
  });

  it('recognizes missing music and caption size or position at the limit', async () => {
    const { dir, apply, model, host } = await setup();
    const p = await loadProject(dir);
    p.captions.style.size = 80;
    p.captions.style.position = .5;
    await saveProject(dir, p);
    for (const text of ['Quieter music', 'Remove music', 'Louder music', 'Make captions smaller', 'Move captions up', 'Show captions']) {
      const result = await apply(text);
      expect(result.changed).toEqual([]);
      expect(result.summary).toMatch(/already|no song/i);
    }
    expect(model.requests).toHaveLength(0);
    expect(host.calls).toHaveLength(0);
  });

  it('keeps repeated volume and visibility requests local, including inside a compound note', async () => {
    const { dir, root, apply, model, host } = await setup();
    await fs.writeFile(path.join(root, 'Library', 'Music', 'Afterglow.mp3'), 'test audio');
    await apply('Add music "Afterglow" and quieter music and hide captions');
    const repeated = await apply('Quieter music and hide captions');
    expect(repeated).toMatchObject({ version: 1, changed: [] });
    expect(repeated.summary).toMatch(/already/i);
    const mixed = await apply('Quieter music and hide captions and tighten pauses');
    expect(mixed).toMatchObject({ version: 2, changed: ['cut'] });
    expect((await loadProject(dir)).captions.enabled).toBe(false);
    expect((await loadProject(dir)).music.level).toBe('quiet');
    expect(model.requests).toHaveLength(0);
    expect(host.calls.filter(c => c.command === 'render')).toHaveLength(2);
  });

  it.each([
    'Always use yellow captions and do something magical',
    'Do something magical and tighten pauses',
    'Yellow captions. Do something magical.',
    'Do something magical. Tighten pauses.',
    'Add title "Keep it here" and do something magical',
    'Animate "both our jackets" and do something magical',
    'Yellow captions and cut "unfinished',
    'Show captions and do something magical',
    'Rewrite my post caption and cut "missing"',
    'Highlight each word in unknowncolor',
    'Highlight each word in #XYZ',
  ])('does not forward or partly apply a failed combination: %s', async text => {
    const { dir, apply, ai, host, model } = await setup();
    const before = await fs.readFile(path.join(dir, 'project.json'));
    await expect(apply(text)).rejects.toBeTruthy();
    expect(await fs.readFile(path.join(dir, 'project.json'))).toEqual(before);
    expect(await ai.styleRules()).toEqual([]);
    expect(host.animations).toHaveLength(0);
    expect(model.requests).toHaveLength(0);
    expect(host.calls).toHaveLength(0);
  });

  it('places explicitly timed attachments locally and refuses unused attachments without a model call', async () => {
    const { dir, apply, model } = await setup();
    const asset = 'work/assets/attach-deadbeef-sun.png';
    await fs.mkdir(path.join(dir, 'work', 'assets'));
    await fs.writeFile(path.join(dir, asset), tinyPng());
    await fs.writeFile(path.join(dir, asset + '.attach.json'), JSON.stringify({ asset, name: 'sun.png', kind: 'image' }));
    await expect(apply('Yellow captions', [asset])).rejects.toMatchObject({ code: 'offline_note' });
    await apply('Show this when I say "clouds parted"', [asset]);
    expect((await loadProject(dir)).broll[0].asset).toBe(asset);
    expect(model.requests).toHaveLength(0);
  });
});

describe('post rewrites', () => {
  it('keeps a draft local, then sends a standalone creative rewrite to the selected provider', async () => {
    const post = { caption: 'Ten seconds of light made it worth the climb.', hashtags: ['coast', 'rain', 'climb', 'hike', 'light'], keywords: ['coast'] };
    const { dir, apply, model } = await setup(true, [
      { toolCalls: [call('write_post', post)] },
      { toolCalls: [call('finish', { summary_for_user: 'I rewrote the post caption.' })] },
    ]);
    await apply('Write a post');
    expect(await apply('Write a post')).toMatchObject({ version: 1, changed: [] });
    expect(model.requests).toHaveLength(0);
    await apply('Rewrite my post caption');
    expect(model.requests).toHaveLength(2);
    expect((await loadProject(dir)).post.caption).toBe(post.caption);
  });

  it('offers a different offline extract without reintroducing a cut phrase or losing a correction', async () => {
    const { dir, apply, model } = await setup(false);
    await apply('Cut "the rain had soaked through both our jackets" and replace "clouds" with "mists" and write a post');
    const first = (await loadProject(dir)).post;
    await apply('Rewrite my post caption');
    const next = (await loadProject(dir)).post;
    expect(next.caption).not.toBe(first.caption);
    expect(next.caption).toMatch(/mists/i);
    expect(JSON.stringify(next)).not.toMatch(/rain|clouds|jackets/i);
    expect(model.requests).toHaveLength(0);
  });

  it('keeps a rewrite inside a local combination on the device', async () => {
    const { apply, model } = await setup();
    await apply('Write a post');
    const result = await apply('Rewrite my post and tighten pauses');
    expect(result.changed.sort()).toEqual(['cut', 'post']);
    expect(model.requests).toHaveLength(0);
  });

  it('explains when there is no second extract rather than making a duplicate', async () => {
    const { apply, host } = await setup(false, [], ['One short sentence.']);
    await apply('Write a post');
    const r = await apply('Rewrite my post');
    expect(r.changed).toEqual([]);
    expect(r.summary).toMatch(/another|already|one sentence/i);
    expect(host.calls).toHaveLength(1);
  });
});

describe('local caption motion and highlighting', () => {
  it('can highlight each spoken word, animate captions, and disable each option independently', async () => {
    const { apply, model, dir } = await setup();
    await apply('Highlight spoken words in yellow and pop in captions');
    expect((await loadProject(dir)).captions.style).toMatchObject({ highlightColor: '#FFD54A', pop: true });
    await apply('Turn off word highlighting');
    expect((await loadProject(dir)).captions.style).toMatchObject({ highlightColor: null, pop: true });
    await apply('Turn off caption motion and highlight each word');
    expect((await loadProject(dir)).captions.style).toMatchObject({ highlightColor: '#FFD54A', pop: false });
    const same = await apply('Turn off caption motion and highlight spoken words in yellow');
    expect(same.changed).toEqual([]);
    expect(model.requests).toHaveLength(0);
  });

  it('chooses mint against yellow, supports a custom hex and persists named preferences locally', async () => {
    const { apply, ai, dir } = await setup(false);
    await apply('Yellow captions and highlight each word');
    expect((await loadProject(dir)).captions.style.highlightColor).toBe('#66EFC3');
    await apply('Highlight each word in #aBc123');
    expect((await loadProject(dir)).captions.style.highlightColor).toBe('#ABC123');
    const r = await apply('Always highlight spoken words in coral and always pop in captions');
    expect(r.styleRulesAdded).toHaveLength(2);
    const { dir: next } = await makeProject({ lines });
    await ai.firstEdit(next, ignore);
    expect((await loadProject(next)).captions.style).toMatchObject({ highlightColor: '#FF785E', pop: true });
  });
});
