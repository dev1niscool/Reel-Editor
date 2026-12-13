// Exercise the full editor with fixed responses. This suite never uses a live account.
import { describe, it, expect } from 'vitest';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { createAI, loadProject, ReplayProvider, pickTakes, ModelProvider } from '../src';
import { FakeHost, makeProject, tinyPng, tmpDir } from './helpers';

const FIX = path.join(__dirname, '..', 'fixtures');
async function breadSetup() {
  const { root, dir, transcript } = await makeProject();
  await fsp.writeFile(path.join(root, 'Library', 'Music', 'gentle piano.mp3'), 'x');
  await fsp.writeFile(path.join(root, 'Library', 'Music', 'upbeat drums.mp3'), 'x');
  await fsp.writeFile(path.join(root, 'Library', 'Images', 'sourdough loaf.png'), tinyPng([200, 160, 90]));
  await fsp.writeFile(path.join(root, 'Library', 'Images', 'bag of flour.png'), tinyPng([240, 240, 230]));
  const host = new FakeHost(root);
  return { root, dir, transcript, host };
}

function model(name: string): ModelProvider {
  const file = path.join(FIX, `${name}.json`);
  return new ReplayProvider(file);
}

describe('recorded sessions (replay)', () => {
  it('firstEdit picks the later hook take and builds a full edit', async () => {
    const { dir, host } = await breadSetup();
    const ai = createAI({ host, settingsDir: tmpDir(), providerOverride: model('firstEdit-bread') });
    const r = await ai.firstEdit(dir, () => undefined);
    const p = await loadProject(dir);
    const kept = new Set(p.cut.keep.flatMap((a) => {
      const i = Number(a.from.slice(1)); const j = Number(a.to.slice(1));
      return Array.from({ length: j - i + 1 }, (_, k) => `w${i + k}`);
    }));
    expect(kept.has('w16')).toBe(true);      // later, complete hook take
    expect(kept.has('w0')).toBe(false);      // earlier hook take dropped
    expect(kept.has('w10')).toBe(false);     // "let me try that again" dropped
    expect(kept.has('w56')).toBe(true);      // ending kept
    expect(p.music.track).toMatch(/^Library\/Music\//);
    expect(p.post.hashtags).toHaveLength(5);
    expect(p.broll.length).toBeGreaterThan(0);
    expect(r.summary.length).toBeGreaterThan(20);
    expect(r.summary).not.toMatch(/—/);
  });

  it('applyNote changes only the music and saves one style rule', async () => {
    const { dir, host, root } = await breadSetup();
    // start from a finished first edit
    const p0 = await loadProject(dir);
    p0.cut.keep = [{ from: 'w16', to: 'w56' }];
    p0.music = { ...p0.music, enabled: true, track: 'Library/Music/upbeat drums.mp3' };
    await fsp.writeFile(path.join(dir, 'project.json'), JSON.stringify(p0, null, 2));
    const ai = createAI({ host, settingsDir: tmpDir(), providerOverride: model('applyNote-bread'), finalRender: false });
    const r = await ai.applyNote(dir, 'the music is way too loud when I talk about the fridge, and I always want it quieter under my voice', () => undefined);
    const p = await loadProject(dir);
    expect(r.changed).toContain('music');
    expect(r.changed).not.toContain('cut');
    expect(p.cut.keep).toEqual([{ from: 'w16', to: 'w56' }]);
    expect(r.styleRulesAdded.length).toBe(1);
    expect(JSON.parse(await fsp.readFile(path.join(root, 'My style.json'), 'utf8')).rules).toHaveLength(1);
  });

  it('pickTakes on the synthetic transcript', async () => {
    const { transcript } = await breadSetup();
    const r = await pickTakes({ ...transcript, retakes: [{ candidates: [{ from: 'w0', to: 'w8' }, { from: 'w16', to: 'w26' }] }] }, model('pickTakes-bread'));
    expect(r.keep[0].from).toBe('w16');
    expect(r.keep.at(-1)!.to).toBe('w56');
  });
});
