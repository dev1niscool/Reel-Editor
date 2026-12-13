import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createAI, keptWords, loadProject, saveProject } from '../src';
import { planFastNote } from '../src/fastnote';
import { FakeHost, makeProject, tinyPng, tmpDir } from './helpers';

const lines = [
  'Try a cold proof for sourdough.', // 0-5
  'Wait, start again.', // 6-8
  'Mix water and flour.', // 9-12
  'Chill the dough for eighteen hours.', // 13-18
  'Bake the sourdough until golden.', // 19-23
];
const ignore = () => undefined;
async function setup() {
  const { dir, root, transcript } = await makeProject({ lines });
  const host = new FakeHost(root, lines);
  let probes = 0;
  const ai = createAI({ settingsDir: tmpDir(), host, localCodex: { bin: () => { ++probes; return null; } } });
  const apply = (note: string, attachments?: string[]) => ai.applyNote(dir, note, ignore, undefined, { attachments });
  return { dir, root, transcript, host, ai, apply, probes: () => probes };
}

describe('local edits are useful without a connection', () => {
  it('combines styling, timing and framing into a single new version', async () => {
    const { dir, host, apply, probes } = await setup();
    const r = await apply('Make the captions smaller, yellow captions and move captions up. Then tighten pauses and flip video.');
    const p = await loadProject(dir);
    expect(p.captions.style).toMatchObject({ size: 89, color: '#FFD54A', position: .69 });
    expect(p.cut.gapCap).toBeCloseTo(.12);
    expect(p.sources[0].mirror).toBe(true);
    expect(r.changed.sort()).toEqual(['captions', 'cut', 'mirror']);
    expect(p.version).toBe(1);
    expect(p.notes).toHaveLength(1);
    expect(host.calls.map(c => c.command)).toEqual(['render']);
    await apply('Flip it back and make the captions lower case and 2 words per caption');
    const next = await loadProject(dir);
    expect(next.sources[0].mirror).toBeFalsy();
    expect(next.captions.style).toMatchObject({ case: 'lower', maxWords: 2 });
    expect(probes()).toBe(0);
  });

  it('keeps exact word order and previously excluded phrases when splitting a cut', async () => {
    const { dir, transcript, apply } = await setup();
    const p = await loadProject(dir);
    p.cut.keep = [{from:'w19',to:'w23'}, {from:'w9',to:'w18'}];
    await saveProject(dir,p);
    await apply('Cut “water and flour”');
    const q = await loadProject(dir);
    expect(q.cut.keep).toEqual([{from:'w19',to:'w23'},{from:'w9',to:'w9'},{from:'w13',to:'w18'}]);
    expect(keptWords(transcript,q.cut.keep).map(w=>w.w).join(' ')).toBe('Bake the sourdough until golden. Mix Chill the dough for eighteen hours.');
    expect(await apply('Cut "try a cold proof"')).toMatchObject({changed: [], summary: expect.stringMatching(/already out/)});
    await expect(apply('Cut "an entirely missing phrase"')).rejects.toMatchObject({code:'phrase_missing'});
    expect((await loadProject(dir)).version).toBe(1);
  });

  it('refuses ambiguous cuts, supports selecting an occurrence and cannot empty the video', async () => {
    const { dir, apply } = await setup();
    await expect(apply('Cut "sourdough"')).rejects.toMatchObject({code:'phrase_repeated'});
    await apply('Cut the first "sourdough"');
    expect((await loadProject(dir)).cut.keep).toEqual([{from:'w0',to:'w4'},{from:'w6',to:'w23'}]);
    const p = await loadProject(dir);
    p.cut.keep = [{from:'w10',to:'w12'}];
    await saveProject(dir,p);
    await expect(apply('Cut "water and flour"')).rejects.toMatchObject({code:'empty_cut'});
    expect((await loadProject(dir)).cut.keep).toEqual(p.cut.keep);
  });

  it('places multiple zooms without losing earlier ones and keeps quoted commas and conjunctions intact', async () => {
    const { dir, apply } = await setup();
    await apply('Zoom on "water and flour" and zoom in on “eighteen hours”');
    await apply('Add title "Mix, rest and bake" and replace "cold proof" with "cold ferment"');
    const p = await loadProject(dir);
    expect(p.zooms.map(z=>z.anchor)).toEqual([{from:'w10',to:'w12'},{from:'w17',to:'w18'}]);
    expect(p.broll[0]).toMatchObject({treatment:'text-pop',params:{text:'Mix, rest and bake',style:'label'},anchor:{from:'w0',to:'w5'}});
    expect(p.captions.corrections).toEqual([{from:'cold proof',to:'cold ferment'}]);
    await apply('Remove zooms');
    expect((await loadProject(dir)).zooms).toEqual([]);
  });

  it('renders a local animation on the requested phrase', async () => {
    const {dir,apply,host}=await setup();
    await apply('Animate "water and flour"');
    expect(host.animations[0]).toMatchObject({template:'big-quote',params:{text:'water and flour'}});
    expect((await loadProject(dir)).broll[0]).toMatchObject({treatment:'animation',anchor:{from:'w10',to:'w12'}});
  });

  it('places only the unique matching Library asset, with no media search or network access', async () => {
    const { dir, root, host, apply } = await setup();
    const library = path.join(root,'Library');
    await fs.writeFile(path.join(library, 'B-roll', 'coffee-cup.mp4'), 'local mock video');
    await fs.writeFile(path.join(library, 'Images', 'Coffee beans.png'), tinyPng());
    await expect(apply('Show coffee when I say "cold proof"')).rejects.toMatchObject({code:'asset_ambiguous'});
    await expect(apply('Show car when I say "cold proof"')).rejects.toMatchObject({code:'asset_missing'});
    expect(host.calls).toHaveLength(0);
    await apply('Show coffee cup when I say "cold proof"');
    expect((await loadProject(dir)).broll[0]).toMatchObject({asset:'Library/B-roll/coffee-cup.mp4', anchor:{from:'w2',to:'w3'}});
    expect(host.calls.map(c => c.command)).toEqual(['render']);
  });

  it('places validated local attachments, remembers their references and asks about a file with no timing', async () => {
    const {dir,apply,host}=await setup();
    const asset='work/assets/attach-deadbeef-bread.png';
    await fs.mkdir(path.join(dir,'work','assets'));
    await fs.writeFile(path.join(dir,asset),tinyPng());
    await fs.writeFile(path.join(dir,asset+'.attach.json'),JSON.stringify({asset,name:'bread.png',kind:'image'}));
    const ask=await apply('',[asset]);
    expect(ask.summary).toMatch(/when I say/i);
    expect(ask.changed).toEqual([]);
    expect(host.calls).toEqual([]);
    await apply('Show this when I say "until golden"', [asset]);
    const p=await loadProject(dir);
    expect(p.notes[0].attachments).toEqual([asset]);
    expect(p.broll[0]).toMatchObject({asset,anchor:{from:'w22',to:'w23'}});
  });

  it('chooses local music by filename, adjusts the same song and takes it out', async () => {
    const {dir,root,apply}=await setup();
    await fs.writeFile(path.join(root,'Library','Music','calm-piano.mp3'),'local mock audio');
    await apply('Add music "piano" and quieter music');
    expect((await loadProject(dir)).music).toMatchObject({enabled:true,track:'Library/Music/calm-piano.mp3',level:'quiet'});
    await apply('Loop music');
    expect((await loadProject(dir)).music.loop).toBe(true);
    await apply('Stop looping the music');
    expect((await loadProject(dir)).music.loop).toBe(false);
    await apply('Remove music');
    expect((await loadProject(dir)).music).toMatchObject({enabled:false,track:null});
  });

  it('applies only explicit reusable preferences on subsequent local edits', async () => {
    const {ai,dir,root,apply}=await setup();
    await fs.writeFile(path.join(root,'Library','Music','calm.mp3'),'local mock audio');
    const result=await apply('Always use yellow captions and always tighten pauses and always remove music');
    expect(result.styleRulesAdded).toHaveLength(3);
    expect(result.summary).toMatch(/My style/);
    await ai.addStyleRule('Cut "water and flour".');
    await ai.firstEdit(dir,ignore);
    const p=await loadProject(dir);
    expect(p.music.track).toBeNull();
    expect(p.cut).toMatchObject({gapCap:.12,keep:[{from:'w0',to:'w23'}]});
    expect(p.captions.style.color).toBe('#FFD54A');
  });

  it('rolls back a failed later instruction, preferences and created media', async () => {
    const {dir,host,apply,ai}=await setup();
    const before=await fs.readFile(path.join(dir,'project.json'));
    await expect(apply('Always use yellow captions and animate "until golden" and cut "absent"')).rejects.toMatchObject({code:'phrase_missing'});
    expect(await ai.styleRules()).toEqual([]);
    expect(await fs.readFile(path.join(dir,'project.json'))).toEqual(before);
    expect(await fs.readdir(path.join(dir,'work','assets')).catch(()=>[])).toEqual([]);
    expect(host.calls.filter(c=>c.command==='render')).toHaveLength(0);
    host.failRender=true;
    await expect(apply('Always use yellow captions')).rejects.toMatchObject({code:'RENDER_FAILED'});
    expect(await ai.styleRules()).toEqual([]);
    expect(await fs.readFile(path.join(dir,'project.json'))).toEqual(before);
  });

  it('does not guess at negated, unrelated or partially unsupported commands', async () => {
    const {dir,host,apply}=await setup();
    const p = await loadProject(dir);
    const examples = ["Don't remove captions", "Do not turn off the captions", 'No smaller captions', 'Bigger captions on the final clip', 'remove captions in the blue scene', 'keep captions up to date'];
    for (const note of examples) {
      expect(planFastNote(note,p)).toBeNull();
      await expect(apply(note)).rejects.toMatchObject({code:'offline_note'});
    }
    await expect(apply('Bigger captions and do something magical')).rejects.toMatchObject({code:'offline_note'});
    expect(host.calls).toHaveLength(0);
    expect((await loadProject(dir)).captions).toEqual(p.captions);
  });
});

describe('local writing and publishing', () => {
  it('drafts a post, cover and terms from the final edit, respecting later cuts and corrections', async () => {
    const {ai,dir,apply,probes}=await setup();
    const r=await ai.firstEdit(dir,ignore);
    const first=await loadProject(dir);
    expect(r.changed).toContain('post');
    expect(first.post.caption).toMatch(/sourdough/i);
    expect(first.post.caption).not.toMatch(/wait, start again/i);
    expect(first.post.hashtags).toHaveLength(5);
    expect(new Set(first.post.hashtags).size).toBe(5);
    expect(first.post.keywords).toContain('sourdough');
    expect(first.cover.atSourceTime).toBeGreaterThan(0);
    await apply('Cut "try a cold proof for sourdough" and replace "sourdough" with "rye" and write a post');
    const next=await loadProject(dir);
    expect(next.post.caption).toMatch(/rye/i);
    expect(JSON.stringify(next.post)).not.toMatch(/sourdough|cold proof/i);
    expect(probes()).toBe(0);
  });

  it('leaves an authored post and cover intact on a fresh automatic edit', async () => {
    const {ai,dir}=await setup();
    const p=await loadProject(dir);
    p.post.caption='My personal caption.';
    p.cover.text='My title';
    await saveProject(dir,p);
    await ai.firstEdit(dir,ignore);
    const next=await loadProject(dir);
    expect(next.post).toEqual(p.post);
    expect(next.cover).toEqual(p.cover);
  });

  it('turns a creator brief into an editable filming outline without inventing supporting facts', async () => {
    const {ai,probes,host}=await setup();
    const idea='How I proof sourdough\n- Mix water and flour\n- Chill overnight\n- Bake until golden';
    const result=await ai.writeScript(idea,ignore);
    expect(result.hook).toMatch(/sourdough/i);
    expect(result.script).toMatch(/mix water and flour[\s\S]+chill overnight[\s\S]+bake until golden/i);
    expect(result.onScreenText.length).toBeGreaterThan(1);
    expect((await ai.writeScript('My garden',ignore)).script).toMatch(/\[.*\]/);
    await expect(ai.writeScript('  ',ignore)).rejects.toMatchObject({code:'empty_idea'});
    await expect(ai.writeScript('garden',ignore,AbortSignal.abort())).rejects.toMatchObject({code:'cancelled'});
    expect(host.calls).toEqual([]);
    expect(probes()).toBe(0);
  });
});

it('runs an understood compound note locally even with an optional provider selected', async () => {
  const {dir,host}=await setup();
  const model = {id:'fake' as const, supportsImages:false, async complete():Promise<never>{ throw Error('should stay local'); }};
  const ai=createAI({host,settingsDir:tmpDir(),providerOverride:model});
  const result=await ai.applyNote(dir,'Zoom on “water and flour” and yellow captions and write a post',ignore);
  expect(result.changed.sort()).toEqual(['captions','post','zooms']);
});

it('does not destroy a concurrent import when a note fails', async () => {
  const {dir,host,apply}=await setup();
  const render=host.renderAnimation.bind(host);
  const file=path.join(dir,'work','assets','attach-abcd0123-flowers.png');
  host.renderAnimation=async(template,params,out)=>{
    await fs.writeFile(file,tinyPng());
    return render(template,params,out);
  };
  await expect(apply('Animate "water and flour" and cut "nonexistent"')).rejects.toMatchObject({code:'phrase_missing'});
  expect(await fs.readFile(file)).toEqual(tinyPng());
});

it('a failed local first edit restores the original project', async () => {
  const {dir,host,ai}=await setup();
  const before=await fs.readFile(path.join(dir,'project.json'));
  host.failRender=true;
  await expect(ai.firstEdit(dir,ignore)).rejects.toMatchObject({code:'RENDER_FAILED'});
  expect(await fs.readFile(path.join(dir,'project.json'))).toEqual(before);
});

it('brings relevant, repeated topic words to the beginning of a draft instead of generic greetings', async () => {
  const {root,dir}=await makeProject({lines:['Welcome there, this is the first test of local video editing, make captions brighter.', 'The editing stays on this computer.']});
  const ai=createAI({host:new FakeHost(root),settingsDir:tmpDir()});
  await ai.applyNote(dir,'Write a post',ignore);
  const post=(await loadProject(dir)).post;
  expect(post.hashtags[0]).toBe('#editing');
  expect(post.hashtags).not.toContain('#welcome');
  expect(post.hashtags).toContain('#captions');
});

it('can place a single unplaced file in a local follow-up note', async () => {
  const {dir,apply}=await setup();
  const asset='work/assets/attach-deadbeef-pic.png';
  await fs.mkdir(path.join(dir,'work','assets'));
  await fs.writeFile(path.join(dir,asset),tinyPng());
  await fs.writeFile(path.join(dir,asset+'.attach.json'),JSON.stringify({asset,name:'pic.png',kind:'image'}));
  await apply('',[asset]);
  await apply('When I say "until golden"');
  expect((await loadProject(dir)).broll[0]).toMatchObject({asset,anchor:{from:'w22',to:'w23'}});
});
