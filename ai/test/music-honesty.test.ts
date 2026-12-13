// A volume change on a video with no song must not claim it changed anything, and a level change that
// leaves the song out keeps the current song instead of removing it.
import { describe, it, expect } from 'vitest';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { executeTool, newToolState, loadProject, saveProject, StyleStore, ToolContext } from '../src';
import { FakeHost, makeProject } from './helpers';

async function ctxFor() {
  const { root, dir } = await makeProject();
  const ctx: ToolContext = { projectDir: dir, host: new FakeHost(root), style: new StyleStore(() => root), emit: () => undefined, state: newToolState(), supportsImages: true };
  return { ctx, dir, root };
}

describe('choose_music honesty', () => {
  it('no song + "quieter" does nothing and says so', async () => {
    const { ctx, dir } = await ctxFor();
    const r = await executeTool(ctx, 'choose_music', { track: null, startAt: null, level: 'quiet' });
    const c = JSON.parse(r.content);
    expect(c.ok).toBe(false);
    expect(c.note).toMatch(/no song/i);
    expect((await loadProject(dir)).music.track).toBeNull();
  });

  it('a level change without a track keeps the current song', async () => {
    const { ctx, dir, root } = await ctxFor();
    await fsp.mkdir(path.join(root, 'Library', 'Music'), { recursive: true });
    await fsp.writeFile(path.join(root, 'Library', 'Music', 'calm.mp3'), Buffer.from([0]));
    const p = await loadProject(dir);
    p.music.track = 'Library/Music/calm.mp3';
    p.music.enabled = true;
    p.music.level = 'under-voice';
    await saveProject(dir, p);
    await executeTool(ctx, 'choose_music', { track: null, startAt: null, level: 'quiet' });
    const after = (await loadProject(dir)).music;
    expect(after.track).toBe('Library/Music/calm.mp3');
    expect(after.level).toBe('quiet');
  });
});

it('can loop an existing track without replacing or restarting it', async () => {
  const {ctx, dir, root}=await ctxFor();
  const absent=await executeTool(ctx,'choose_music',{loop:true});
  expect(JSON.parse(absent.content).ok).toBe(false);
  const p=await loadProject(dir);
  const track='Library/Music/local.mp3';
  await fsp.writeFile(path.join(root,track),'');
  p.music={...p.music,track,startAt:2,enabled:true};
  await saveProject(dir,p);
  const on=await executeTool(ctx,'choose_music',{loop:true});
  expect(on.isError).toBe(false);
  expect((await loadProject(dir)).music).toMatchObject({track,loop:true,startAt:2});
  await executeTool(ctx,'choose_music',{level:'quiet'});
  expect((await loadProject(dir)).music.loop).toBe(true);
  const view=await executeTool(ctx,'get_project',{});
  expect(JSON.parse(view.content).music.loop).toBe(true);
  await executeTool(ctx,'choose_music',{loop:false});
  expect((await loadProject(dir)).music).toMatchObject({track,loop:false,startAt:2});
});
