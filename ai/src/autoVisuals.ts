// One pass for version 1. The model identifies subjects by word ID. Choosing paths,
// search terms, network limits, timeline positions and layout stays on the device.
import { basename, extname } from 'node:path'
import { approxOutputTimes, nextBrollId, saveProject, validateProject, wordIndex, type Project, type Transcript, type Word, type WordAnchor } from './project'
import { visibleWords } from './localWriting'
import { listLibraryFiles, load, resolveAsset, type ToolContext } from './tools'
import { AIError } from './types'

type Kind = 'image' | 'video'
type Pick = {topic:string; kind:Kind; start:number; end:number; anchor:WordAnchor; asset?:string; score:number}
type Interval = {start:number; end:number}
const isVideo = (ref:string) => /\.(?:mp4|m4v|mov|webm)$/i.test(ref)
const tokens = (name:string) => name.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []

// When the agent skips planning, search only for known concrete subjects heard
// verbatim. Never send a line of dialogue or a filename as a fallback.
const subjects = new Set((
  'ocean oceans waves sea beach beaches cliff cliffs coast island islands mountain mountains sky sunrise sunset clouds rain waterfall waterfalls ' +
  'snow river lake forest trees tree flowers flower garden plant plants park woods desert sun earth moon stars planet space galaxy mars venus saturn jupiter neptune uranus pluto mercury rocket astronaut astronauts nebula galaxies orbit eclipse comet cosmos hubble apollo artemis asteroid universe lunar nasa ' +
  'coffee beans espresso tea chocolate bread dough sourdough bakery flour loaf pizza recipe kitchen fruit apples apple lemon cheese pasta ' +
  'bicycle bike car cars bus train boat boats ship airplane plane airport traffic bridge tower house buildings city skyline street road travel ' +
  'camera smartphone laptop computer keyboard screen monitor headphones microphone guitar piano violin books book notebook pencil painting paint ' +
  'electricity battery robot robots factory solar wind energy software programming technology internet server data satellite telescope ' +
  'gym running hiking skiing skating surfing swimming football tennis basketball baseball cycling sports yoga exercise workout shoes marathon ' +
  'fox wolf bear panda penguin shark otter koala zebra giraffe eagle hawk orchid rose sunflower deer owl rabbit squirrel frog monkey leopard cheetah gorilla parrot coral flamingo penguins dinosaur elephant lion tiger horse dog cat dogs cats bird birds dolphin whale fish turtle animals wildlife butterfly bee honey cows farm farming ' +
  'playa montañas café bosque montaña mar cielo soleil plage forêt lago jardin jardín'
).split(' '))
for (const phrase of ['milky way','black hole','solar eclipse','solar system','space station','northern lights','bald eagle','polar bear','red fox','coral reef']) subjects.add(phrase)
const generic = new Set(('the and just can what very also words have was has had how want only like that they but really going later here thing now there this for from with always about into could before after never when just are not').split(' '))
const privateContext = /\b(?:name|named|address|email|password|passcode|secret|credential|confidential|username|patient|diagnosis|account|token|passport|contact|private|phone|pin|login|ssn)\b|@|https?:|www\.|[\\/]/i
const clean = (w:Word) => w.w.normalize('NFKC').trim().replace(/^[“"'(¿¡]+|[.,!?…。，！？)"”']+$/gu,'')
function topicAt(words:Word[],start:number,last:number):string|null {
  if (last<start || last-start>=4 || last>=words.length) return null
  const snippet = words.slice(start,last+1).map(clean)
  if (snippet.some(term => !/^\p{L}[\p{L}\p{M}]{1,21}$/u.test(term) || generic.has(term.toLowerCase()))) return null
  const context = words.slice(Math.max(0,start-3),last+3).map(w=>w.w).join(' ')
  if (privateContext.test(context)) return null
  // Do not lowercase unknown capitalized names and pass them on as topics.
  const q=snippet.join(' ').toLowerCase()
  if (!subjects.has(q) && snippet.some(s=>/\p{Lu}/u.test(s) && !subjects.has(s.toLowerCase()))) return null
  return q.length >= 3 && q.length <= 60 ? q : null
}

// Use the best filename match, preferring exact, short matches over incidental words.
// This index stays local, and excludes the creator's raw takes and prior exports.
function bySubject(refs:string[], used:Set<string>) {
  const lookup=new Map<string,{asset:string; cost:number}>()
  for (const asset of refs) {
    if (used.has(asset)) continue
    const stem = basename(asset,extname(asset)).replace(/^(?:Commons|Flickr|NASA|iNaturalist) (.+) - [a-f0-9]{8}$/i,'$1')
    const parts=tokens(stem)
    for(let i=0;i<parts.length;i++) for(let n=1;n<=4 && i+n<=parts.length;n++) {
      const term=parts.slice(i,i+n).join(' ')
      const cost=parts.length-n
      if (cost>0 && n===1 && !subjects.has(term)) continue
      if (cost<(lookup.get(term)?.cost ?? Infinity)) lookup.set(term,{asset,cost})
    }
  }
  return lookup
}

function plan(ctx:ToolContext,p:Project,t:Transcript,refs:string[]) {
  const words=visibleWords(p,t)
  if (!words.length) return []
  const keep=p.cut.keep.length?p.cut.keep:[{from:words[0].id,to:words.at(-1)!.id}]
  const times=approxOutputTimes(t,keep,p.cut.gapCap ?? .25)
  const clock=(i:number) => times.get(words[i].id)!
  const raw=wordIndex(t).byId
  const duration=clock(words.length-1).e
  const used=new Set<string>()
  const occupied:Interval[]=[]
  for (const item of p.broll) {
    if (item.asset) used.add(item.asset)
    const a=raw.get(item.anchor.from),b=raw.get(item.anchor.to)
    if (a===undefined || b===undefined) continue
    const hits=t.words.slice(a,b+1).flatMap(w=>times.has(w.id)?[times.get(w.id)!]:[])
    if (!hits.length) continue
    const start=Math.max(0,Math.min(...hits.map(w=>w.s))-(item.leadIn ?? .13))
    const hold=typeof item.params?.hold==='number'?item.params.hold:2
    occupied.push({start,end:Math.max(start+hold,Math.max(...hits.map(w=>w.e))+.35)})
  }
  const files=bySubject(refs,used)
  const proposed = new Map((ctx.visualPlan ?? []).map(m=>[m.from,m]))
  const candidates:Pick[]=[]
  const contiguous=(i:number) => i+1<words.length && words[i].source===words[i+1].source &&
    raw.get(words[i].id)!+1===raw.get(words[i+1].id) && words[i+1].s-words[i].e < .75 && !/[.!?。！？]$/.test(words[i].w)
  for(let i=0;i<words.length;i++) {
    const mark=proposed.get(words[i].id)
    let last=i
    while(last-i<3 && contiguous(last))last++
    for(let j=i;j<=last;j++){
      const suggested=mark?.to===words[j].id
      const term=words.slice(i,j+1).map(w=>clean(w).toLowerCase()).join(' ')
      const local=files.get(term)
      if(!local && !suggested && !subjects.has(term))continue
      if(!local && !topicAt(words,i,j))continue
      const start=Math.max(0,clock(i).s-.13)
      if(duration-start<.65 && duration>1.3) continue
      let end=j
      while(end-i<6 && contiguous(end) && clock(end+1).e-start<=2.05)end++
      const kind=local ? (isVideo(local.asset)?'video':'image') : suggested ? mark.kind : 'image'
      const score=(suggested?100:0)+(local?50:0)+(j-i)*5+(subjects.has(term)?2:0)
      candidates.push({topic:term,kind,start,end:Math.max(start+2,clock(end).e+.05),asset:local?.asset,score,
        anchor:{from:words[i].id,to:words[end].id}})
    }
  }
  const slots:Pick[]=[]
  const terms=new Set<string>()
  const max=Math.min(7,Math.max(1,Math.ceil(duration/3.6)))
  for(const item of candidates.sort((a,b)=>b.score-a.score||a.start-b.start)){
    if(terms.has(item.topic)||item.asset && used.has(item.asset))continue
    if(occupied.some(w=>Math.abs(w.start-item.start)<2.5 || item.start<w.end+.15 && item.end+.15>w.start))continue
    occupied.push(item)
    if(item.asset)used.add(item.asset)
    slots.push(item)
    terms.add(item.topic)
    if(slots.length>=max)break
  }
  slots.sort((a,b)=>a.start-b.start)
  // Ask for a mix even if a model omitted planning or proposed only one kind.
  if(slots.length>1 && !slots.some(s=>s.kind==='video')){
    const clip=slots.find(s=>!s.asset)
    if(clip)clip.kind='video'
  }
  if(slots.length>1 && !slots.some(s=>s.kind==='image')){
    const photo=slots.findLast(s=>!s.asset)
    if(photo)photo.kind='image'
  }
  return slots
}

type VisualPass = {added:string[]; summary:(renderedBroll:unknown)=>string}

export async function addFirstVisuals(ctx:ToolContext,session?:AbortSignal,imageSources:'commons'|'all'='commons'):Promise<VisualPass> {
  const skip = (summary=''):VisualPass => ({added:[],summary:()=>summary})
  if (!ctx.visualPlan || session?.aborted) return skip()
  const {p,t}=await load(ctx)
  if (p.version>0) return skip()
  const refs=await Promise.all([listLibraryFiles(ctx,'broll'),listLibraryFiles(ctx,'images')])
  const slots=plan(ctx,p,t,refs.flat())
  if(!slots.length) return p.broll.some(b=>b.asset) ? skip() :
    skip(' No suitable visual cue was found in the kept words. You can add a cutaway in Visuals.')
  ctx.emit({type:'status',phase:'edit',message:'Matching photos and video B-roll to your words',thinking:false})
  const signal=AbortSignal.any([AbortSignal.timeout(35_000), ...[session,ctx.signal].filter((s):s is AbortSignal=>!!s)])
  const used=new Set<string>()
  const fetched=new Set<string>()
  let next=0, attempts=0
  const worker=async()=>{
    while(next<slots.length && !signal.aborted && ctx.host.findStock){
      const slot=slots[next++]
      if(slot.asset)continue
      const kinds:Kind[]=slot.kind==='video'?['video','image']:['image','video']
      for(const kind of kinds) {
        if (signal.aborted || attempts>=10)break
        attempts++
        try {
          const ref=await ctx.host.findStock(slot.topic,kind,signal,used,imageSources)
          if (!ref || signal.aborted || fetched.has(ref))continue
          const file=resolveAsset(ctx,ref)
          if(!file || !/^Library\/(?:Images|B-roll)\//.test(file.ref))continue
          slot.asset=file.ref
          fetched.add(file.ref)
          break
        } catch { /* Bad or unavailable media must not fail an otherwise usable edit. */ }
      }
    }
  }
  await Promise.all([worker(),worker()])
  if(ctx.signal?.aborted)throw new AIError('cancelled','Stopped.')
  if(session?.aborted)return skip()
  const added:string[]=[]
  const videos=new Set<string>()
  for(const slot of slots){
    if(!slot.asset || p.broll.some(b=>b.asset===slot.asset))continue
    try {
      const file=resolveAsset(ctx,slot.asset)
      if(!file)continue
      const video=isVideo(file.ref)
      const id=nextBrollId(p)
      p.broll.push({id,anchor:slot.anchor,asset:file.ref,treatment:video?'full-frame':'card-above-head',leadIn:.13,params:video?{fit:'cover'}:{}})
      if(validateProject(p,t).length) { p.broll.pop();continue }
      added.push(id)
      if(video)videos.add(id)
    } catch { /* A local file can be renamed between discovery and placement. */ }
  }
  if(!added.length)return skip(' I couldn’t find suitable B-roll for this cut. You can still add files in Visuals.')
  await saveProject(ctx.projectDir,p)
  ctx.state.changed.add('broll')
  ctx.emit({type:'tool',name:'add_broll',summary:'Matched visuals to your words.'})
  // A successful render can skip an unavailable file. Keep the slot editable
  // and count only this pass's matches that made it into the finished video.
  return {added,summary:rows=>{
    const skipped=new Set(Array.isArray(rows) ? rows.filter(r=>r?.skipped).map(r=>r.id) : [])
    const shown=added.filter(id=>!skipped.has(id))
    const clips=shown.filter(id=>videos.has(id)).length
    const photos=shown.length-clips
    const missed=added.length-shown.length
    const kinds=[photos && (photos===1?'1 photo':photos+' photos'),clips && (clips===1?'1 clip':clips+' clips')].filter(Boolean).join(' and ')
    const placed=kinds?' I added '+kinds+' to the first cut.':''
    const warning=missed?' The export skipped '+missed+(missed===1?' match.':' matches.'):''
    return placed+warning+' Review the matches in Visuals.'
  }}
}
