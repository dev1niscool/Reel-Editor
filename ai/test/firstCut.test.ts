import { describe, expect, it } from 'vitest'
import { copyFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createAI, loadProject, saveProject } from '../src'
import { readFirstCut, scoreOrder } from '../src/firstCut'
import { call, FakeHost, makeProject, makeTranscript, ScriptedModel, tmpDir } from './helpers'

const songs = {
  'Paper Planes':'paper-planes',
  Afterglow:'afterglow',
  'Night Drive':'night-drive',
}

async function render(style: string, score: boolean, line: string, replace = false) {
  const { root, dir } = await makeProject({ lines:[line], withAnalysis:false })
  const lib = join(root, 'Library', 'Music')
  for (const [name,slug] of Object.entries(songs)) {
    const target = join(lib,name+'.mp3')
    if (replace) await writeFile(target, 'private audio with a colliding name')
    else await copyFile(join(__dirname,'../../site/assets/music',slug+'.mp3'), target)
  }
  await writeFile(join(lib,'00 personal recording.mp3'),'my voice')
  const project = await loadProject(dir)
  project.firstCut = {style,score}
  await saveProject(dir,project)
  const host = new FakeHost(root)
  const editor = createAI({ host,settingsDir:tmpDir() })
  const result = await editor.firstEdit(dir, () => {})
  return {project:await loadProject(dir),result}
}

describe('new video directions', () => {
  it('accepts only the three profiles and a real boolean', () => {
    expect(readFirstCut({style:'story', score:true, instruction:'outside direction'})).toEqual({style:'story',score:true})
    const settings = {style:'story',score:true,visuals:true}
    expect(readFirstCut({...settings,imageSources:'all'})).toEqual({...settings,imageSources:'all'})
    expect(readFirstCut({...settings,imageSources:'https://example.org'})).toBeNull()
    expect(readFirstCut({...settings,visuals:false,imageSources:'all'})).not.toHaveProperty('imageSources')
    for (const value of [null,{},[],{style:'toString',score:true},{style:'clean',score:false},{style:'punchy',score:'yes'}])
      expect(readFirstCut(value)).toBeNull()
  })
  it('uses the script and pace to choose original music without a provider', () => {
    const top = (text: string) => scoreOrder(makeTranscript([text]).words,'story')[0]
    expect(top('Listen to the quiet of a slow morning.')).toBe('Paper Planes')
    expect(top('We took a road trip to the ocean at sunset.')).toBe('Afterglow')
    expect(top('Four fast sprint drills for your next workout.')).toBe('Night Drive')
    expect(top('This project is ready for the next step.')).toBe('Afterglow')
    const words = makeTranscript(['un dos tres cuatro cinco seis siete ocho']).words
    for (const w of words) { w.s /= 2; w.e /= 2 }
    expect(scoreOrder(words,'story')[0]).toBe('Night Drive')
  })
  it('makes a punchy local assembly with highlights and a repeatable original score', async () => {
    const {project,result} = await render('punchy',true,'The race starts now. This is our fastest sprint of the season.')
    expect(project.captions.style).toMatchObject({maxWords:2,pop:true,highlightColor:'#FFD54A'})
    expect(project.cut.gapCap).toBe(.12)
    expect(project.music).toMatchObject({enabled:true, track:'Library/Music/Night Drive.mp3', loop:true})
    expect(result.summary).toContain('Night Drive')
    expect(project.version).toBe(1)
  })
  it('honors no soundtrack and leaves more room to breathe in a natural cut', async () => {
    const {project} = await render('natural',false,'Let us start with this quiet morning routine.')
    expect(project.music).toMatchObject({enabled:false,track:null})
    expect(project.captions.style).toMatchObject({maxWords:4,case:'as-is',pop:false,highlightColor:null})
    expect(project.cut.gapCap).toBe(.48)
  })
  it('prevents connected edits and previews from changing the local soundtrack or reading the music library', async () => {
    const {root,dir} = await makeProject()
    const project = await loadProject(dir)
    project.firstCut = {style:'natural', score:false}
    await saveProject(dir,project)
    await writeFile(join(root,'Library','Music','unshared-recording.mp3'),'private')
    const host = new FakeHost(root)
    const model = new ScriptedModel([
      {toolCalls:[call('list_library',{kind:'music'}),call('choose_music',{track:'Library/Music/guess.mp3'}),call('set_gap_cap',{seconds:.2})]},
      {toolCalls:[call('set_cut',{keep:[{from:'w16',to:'w26'}]}),call('write_post',{caption:'A bake',hashtags:['bread'], keywords:['bake']}),call('set_cover',{atSourceTime:3,source:null,text:'Fresh bread'})]},
      {toolCalls:[call('finish',{summary_for_user:'I cut the first take.'})]}
    ])
    const ai = createAI({host,settingsDir:tmpDir(),providerOverride:model})
    await ai.firstEdit(dir,()=>{})
    const edited = await loadProject(dir)
    expect(edited.music).toMatchObject({enabled:false,track:null})
    expect(edited.cut.gapCap).toBe(.48)
    expect(host.calls.filter(c=>c.command==='render').every(c=>!c.args.includes('--music'))).toBe(true)
    expect(host.calls.some(c=>c.command==='analyze-music')).toBe(false)
    expect(JSON.stringify(model.requests)).not.toContain('unshared-recording')
    expect(model.requests[0].tools?.some(t=>t.name==='choose_music')).toBe(false)
  })

  it('does not select a personal file, even if it has the name of a bundled score', async () => {
    const {project,result} = await render('story',true,'Our best hike took us to the coast.',true)
    expect(project.music).toMatchObject({enabled:false,track:null})
    expect(result.summary).not.toMatch(/your song|personal recording/)
  })
})
