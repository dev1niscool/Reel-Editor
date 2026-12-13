// Keep the asset surface local even if a stale fixture or untrusted reply asks for a web action.
import { describe, it, expect } from 'vitest';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { createAI, executeTool, loadProject, newToolState, runAgent, saveProject, StyleStore, toolSchemas, ToolContext } from '../src';
import { call, FakeHost, makeProject, ScriptedModel, tmpDir } from './helpers';

async function setup() {
  const { dir, root } = await makeProject();
  const host = new FakeHost(root);
  host.engineAssets = true;
  const ctx: ToolContext = { projectDir: dir, host, style: new StyleStore(() => root), emit: () => {}, state: newToolState(), supportsImages: false };
  return { host, ctx, dir, root };
}

describe('local asset boundary', () => {
  it.each(['search_images', 'fetch_image', 'capture_website', 'reel_editor.fetch_image'])('refuses %s before invoking the host', async name => {
    const { ctx, host } = await setup();
    const args = name === 'search_images' ? { query: 'sensitive' } : { url: 'https://example.invalid/a.png' };
    const out = await executeTool(ctx, name, args);
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/unknown tool/);
    expect(host.calls).toEqual([]);
    expect(JSON.stringify(toolSchemas())).not.toMatch(/search_images|capture_website|fetch_image|image search query/i);
  });

  it('the inline b-roll shortcut cannot trigger a search', async () => {
    const { host, ctx } = await setup();
    const r = await executeTool(ctx, 'add_broll', { anchor:{from:'w0', to:'w4'}, treatment:'side-card', search:'sensitive' });
    expect(r.isError).toBe(true);
    expect(host.calls).toEqual([]);
  });

  it.each(['data:image/svg+xml,<svg/>','https://example.invalid/logo.png','work/transcript.json','work/assets/credits.json'])('never asks the renderer to read %s as a graphic', async image => {
    const { ctx, host, dir } = await setup();
    await fsp.mkdir(path.join(dir, 'work', 'assets'));
    await fsp.writeFile(path.join(dir, 'work', 'assets', 'credits.json'), '{}');
    const out = await executeTool(ctx, 'make_animation', { template:'logo-pop', params:{image} });
    expect(out.isError).toBe(true);
    expect(host.animations).toHaveLength(0);
  });

  it('raw takes and old notes stay out of model context', async () => {
    const { root, dir, ctx } = await setup();
    const p = await loadProject(dir);
    p.notes.push({version: 0, text:'confidential note', at:'', applied:[]});
    p.captions.vocabulary = ['UnspokenName'];
    p.captions['unknown'] = 'private path';
    p.broll = [{ id:'b1', anchor:{from:'w0', to:'w2'}, asset:null, treatment:'text-pop', params:{text:'Okay'}, private:'secret' }];
    await saveProject(dir, p);
    await fsp.writeFile(path.join(root, 'Library', 'Raw takes', 'confidential.mp4'), '');
    const out = await executeTool(ctx, 'get_project', {});
    expect(out.content).not.toMatch(/confidential|take01|UnspokenName|private path|secret/);
    expect(out.content).toContain('Okay');
    const raw = await executeTool(ctx, 'list_library', {kind:'raw'});
    expect(raw.isError).toBe(true);
    expect(raw.content).not.toContain('confidential');
  });

  it('a restricted proofreader cannot run editor actions omitted from its catalog', async () => {
    const { ctx, dir, host } = await setup();
    const p = await loadProject(dir);
    const provider = new ScriptedModel([
      { toolCalls: [call('set_gap_cap', {seconds:0.55}), call('other.render_draft')] },
      { toolCalls: [call('finish',{summary_for_user:'Stopped.'})] },
    ]);
    await runAgent({provider, task:'proofread', system:'private', ctx, onEvent:() => {}, tools:['add_caption_correction','finish']});
    expect(await loadProject(dir)).toEqual(p);
    expect(host.calls).toEqual([]);
    const results = provider.requests[1].messages.at(-1) as any;
    expect(results.results.map((r: any) => r.isError)).toEqual([true,true]);
  });
});

it('never follows symlinked Library directories when listing or assigning files', async () => {
  const {ctx,root}=await setup();
  const other=tmpDir();
  await fsp.mkdir(path.join(other,'Images'));
  await fsp.writeFile(path.join(other,'Images','private-name.png'),'x');
  await fsp.rename(path.join(root,'Library'), path.join(root,'Old Library'));
  await fsp.symlink(other,path.join(root,'Library'),'junction');
  expect((await executeTool(ctx,'list_library',{kind:'images'})).content).not.toContain('private-name');
  const action = await executeTool(ctx,'add_broll',{anchor:{from:'w0',to:'w2'},treatment:'side-card',asset:'Library/Images/private-name.png'});
  expect(action.isError).toBe(true);
});

it('rejects redirected project assets before rendering a local animation', async () => {
  const {dir,host}=await setup();
  const other=tmpDir();
  await fsp.symlink(other,path.join(dir,'work','assets'),'junction');
  const ai = createAI({host,settingsDir:tmpDir()});
  await expect(ai.applyNote(dir,'Animate "twenty bucks"',()=>{})).rejects.toThrow();
  expect(host.animations).toHaveLength(0);
  expect(await fsp.readdir(other)).toEqual([]);
});
