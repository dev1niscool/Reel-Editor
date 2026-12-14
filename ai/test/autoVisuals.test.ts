import { describe, expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { call, FakeHost, makeProject, ScriptedModel, tmpDir } from './helpers'
import { createAI, loadProject, saveProject, type AgentEvent, type EngineHost } from '../src'

const lines = [
  'The ocean glows just before the sun comes up.', // w0..8
  'I brew coffee here while everyone is still asleep.', // w9..17
  'I walk to the mountain just after breakfast each morning.' // w18..27
]
const moments = [
  {from:'w1',to:'w1',kind:'video'},
  {from:'w11',to:'w11',kind:'image'},
  {from:'w22',to:'w22',kind:'video'}
]
const originalCut = [{from:'w0',to:'w27'}]
async function setup(options: {expanded?:boolean; enabled?:boolean|null; local?: boolean; omit?: boolean; cut?: typeof originalCut; script?:string[]; plan?: typeof moments; overlay?:boolean} = {}) {
  const {dir,root} = await makeProject({lines:options.script ?? lines})
  const project = await loadProject(dir)
  project.firstCut = { style:'story',score:false, ...(options.expanded?{imageSources:'all'}:{}), ...(options.enabled===null ? {} : {visuals:options.enabled ?? true}) }
  if (options.overlay) project.broll=[{id:'b1',anchor:{from:'w0',to:'w4'},asset:null,treatment:'text-pop',params:{text:'Daybreak'}}]
  await saveProject(dir,project)
  const provider = new ScriptedModel([
    {toolCalls:[
      call('set_cut',{keep:options.cut ?? originalCut}),
      ...(options.omit ? [] : [call('plan_visuals',{moments:options.plan ?? moments})]),
      call('write_post',{caption:'A new day.',keywords:['day'],hashtags:['morning']})
    ]},
    {toolCalls:[call('finish',{summary_for_user:'I kept the morning routine.'})]}
  ])
  const stock = vi.fn<NonNullable<EngineHost['findStock']>>(async (query,kind) => {
    const ref = kind==='video' ? 'Library/B-roll/'+query+'.mp4' : 'Library/Images/'+query+'.jpg'
    await writeFile(join(root,ref),'imported media')
    return ref
  })
  const host = Object.assign(new FakeHost(root),{findStock:stock})
  const ai = createAI({host,settingsDir:tmpDir(),providerOverride:options.local ? null : provider})
  const events:AgentEvent[]=[]
  const run = async (signal?:AbortSignal) => {
    const result = await ai.firstEdit(dir,e=>events.push(e),signal)
    return { project: await loadProject(dir),result }
  }
  return {host,root,dir,events,ai,stock,provider,run}
}

describe('automatic first-edit visuals',()=>{
  it('saves local clips and downloaded pictures in version one with no follow-up note',async()=>{
    const {root,run,stock,events,provider}=await setup()
    await writeFile(join(root,'Library','B-roll','ocean.mp4'),'my local clip')
    const {project,result}=await run()
    expect(provider.requests[0].tools.map(t=>t.name)).toContain('plan_visuals')
    expect(project.version).toBe(1)
    expect(project.broll.map(b=>b.anchor.from)).toEqual(['w1','w11','w22'])
    expect(project.broll[0]).toMatchObject({asset:'Library/B-roll/ocean.mp4',treatment:'full-frame',params:{fit:'cover'}})
    expect(project.broll[1].asset).toBe('Library/Images/coffee.jpg')
    expect(project.broll[2]).toMatchObject({asset:'Library/B-roll/mountain.mp4',params:{fit:'cover'}})
    expect(stock.mock.calls.map(c=>c[0]).sort()).toEqual(['coffee','mountain'])
    expect(result.changed).toContain('broll')
    expect(result.summary).toContain('1 photo and 2 clips')
    expect(result.summary).toContain('Visuals')
    expect(events.some(e=>e.type==='status' && /B-roll/.test(e.message))).toBe(true)
  })
  it('keeps old imports on Commons and uses the broader catalog for newly disclosed projects',async()=>{
    for (const expanded of [false,true]) {
      const {stock,run}=await setup({expanded})
      await run()
      expect(stock.mock.calls.length).toBeGreaterThan(0)
      expect(stock.mock.calls.every(c=>c[4]===(expanded?'all':'commons'))).toBe(true)
    }
  })
  it('counts only rendered matches when a local clip disappears before export',async()=>{
    const {root,dir,host,run,events}=await setup()
    await writeFile(join(root,'Library','B-roll','ocean.mp4'),'my local clip')
    host.renderExtra={layers:2,broll:[
      {id:'b1',treatment:'full-frame',skipped:'A clip is missing.'},
      {id:'b2',treatment:'card-above-head',note:'Card moved beside the face.'},
      {id:'unrelated',skipped:'Not an automatic match.'}
    ]}
    const {project,result}=await run()
    expect(result.summary).toContain('1 photo and 1 clip')
    expect(result.summary).toMatch(/skipped 1 match/i)
    expect(result.summary).toContain('Visuals')
    expect(await readFile(join(dir,'versions','v1','notes.md'),'utf8')).toContain(result.summary)
    expect(project.broll).toHaveLength(3) // The missing slot remains editable.
    expect(events.some(e=>e.type==='tool' && /added 1 photo and 2 clips/i.test(e.summary))).toBe(false)
  })
  it('reports a cut without automatic media if the renderer skipped every match',async()=>{
    const {host,run}=await setup()
    host.renderExtra={layers:0,broll:['b1','b2','b3'].map(id=>({id,skipped:'File missing.'}))}
    const {result}=await run()
    expect(result.version).toBe(1)
    expect(result.summary).toMatch(/skipped 3 matches/i)
    expect(result.summary).not.toMatch(/added \d+ (photo|clip)/i)
    expect(result.summary).toContain('Visuals')
  })
  it('still finds relevant subjects if the provider did not suggest visuals',async()=>{
    const {run,stock}=await setup({omit:true})
    const {project}=await run()
    expect(project.broll.length).toBeGreaterThanOrEqual(2)
    expect(stock.mock.calls.some(c=>c[0]==='coffee')).toBe(true)
  })
  it('keeps a multiword subject intact and skips ambiguous fragments',async()=>{
    const {run,stock}=await setup({expanded:true,omit:true,script:[
      'We found our way back just before the evening.',
      'We saw the Milky Way before returning to camp.',
      'I stopped and waited for everything to fall still again.'
    ]})
    await run()
    expect(stock.mock.calls.map(c=>c[0])).toEqual(['milky way'])
  })
  it('does not use dropped takes or overlap existing layers',async()=>{
    const {run,stock}=await setup({overlay:true,cut:[{from:'w0',to:'w8'},{from:'w18',to:'w27'}]})
    const {project}=await run()
    expect(stock.mock.calls.map(c=>c[0])).not.toContain('coffee')
    expect(stock.mock.calls.map(c=>c[0])).not.toContain('ocean')
    expect(project.broll[0].id).toBe('b1')
    expect(project.broll.some(b=>b.anchor.from==='w22')).toBe(true)
  })
  it.each([{enabled:false},{enabled:null},{local:true}])('skips external searches without a live connection and an enabled upload %j',async options=>{
    const {run,stock,provider}=await setup(options)
    await run()
    expect(stock).not.toHaveBeenCalled()
    expect(provider.requests[0]?.tools.some(t=>t.name==='plan_visuals')).toBeFalsy()
  })
  it('never sends transcript sentences, contact info or credentials as search terms',async()=>{
    const {run,stock}=await setup({script:['My ada@example.org is not a safe public keyword today.','My password ocean is very private do not disclose.','The link is at https://example.org do not open this one.']})
    await run()
    expect(stock).not.toHaveBeenCalled()
  })
  it('tries photos when no clip is available and keeps exporting when there are no matches',async()=>{
    const {run,stock}=await setup()
    stock.mockResolvedValue(null)
    const {project,result}=await run()
    expect(project.version).toBe(1)
    expect(stock.mock.calls.some(c=>c[0]==='ocean'&&c[1]==='image')).toBe(true)
    expect(result.summary).toMatch(/no suitable|couldn.t find/i)
    expect(stock.mock.calls.length).toBeLessThanOrEqual(10)
  })
  it('cancels active searches on disconnect and discards late results',async()=>{
    const {ai,stock,run}=await setup()
    stock.mockImplementation(async(_query,_kind,signal)=>{
      await ai.setActive('none')
      expect(signal.aborted).toBe(true)
      return null
    })
    const {project}=await run()
    expect(stock).toHaveBeenCalled()
    expect(stock.mock.calls.length).toBeLessThanOrEqual(2)
    expect(project.broll).toEqual([])
  })
  it('does not make a version if cancelled while matching',async()=>{
    const {dir,stock,run}=await setup()
    const ac=new AbortController()
    stock.mockImplementation(async()=>{ac.abort();return null})
    await expect(run(ac.signal)).rejects.toMatchObject({code:'cancelled'})
    expect((await loadProject(dir)).version).toBe(0)
  })
})
