import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatAction, ExportResult, ProjectDetail, Word } from '../../../shared/api'
import { ACTION_LABELS } from '../../../shared/notes'
import { EMPTY_LIVE, liveFromDetail, reduceLive, timeLeftWords, type LiveState } from '../../../shared/live'
import { reel, userMessage } from '../api'
import type { Go } from '../nav'
import { Confirm, Modal, MoreMenu, Progress, Spinner, Thinking } from '../components/ui'
import { ExportDialog } from '../components/ExportDialog'
import { Timeline } from '../components/Timeline'
import { Transcript } from '../components/Transcript'
import { Icon, type IconName } from '../components/icons'
import { PhonePlayer } from '../components/Player'
import { rawFrame, type CaptionPreview } from '../components/captionPreview'
import { EXPORT_EVENT } from '../components/Palette'
import { NOTE_DROP_DONE, useNotify } from '../App'
import { useEditingProvider } from '../components/provider'
import { ShowMeHow, type Tab } from './ShowMeHow'
import { AttachmentChips, AttachmentThumb, useNoteAttachments } from '../components/NoteAttachments'

const ACTION_TAB: Partial<Record<ChatAction, Tab>> = {
  'open-cut': 'cut',
  'open-captions': 'captions',
  'open-music': 'music',
  'open-broll': 'broll',
  'open-cover': 'cover',
  'open-post': 'post',
  'open-editor': 'cut'
}

const CHANGE_LABEL: Record<Tab, string> = {
  cut: 'Updating your cut',
  captions: 'Updating your subtitles',
  music: 'Updating your music',
  broll: 'Updating your pictures',
  cover: 'Updating your cover',
  post: 'Updating your video'
}

const IG_KEY = 'reel.instagram-overlay'
const TOOLS: { tab: Tab; label: string; icon: IconName; add: string; change: string }[] = [
  { tab: 'cut', label: 'Cut', icon: 'scissors', add: 'check-cut', change: 'check-cut' },
  { tab: 'captions', label: 'Captions', icon: 'captions', add: 'change-captions', change: 'change-captions' },
  { tab: 'music', label: 'Music', icon: 'music', add: 'add-song', change: 'change-music' },
  { tab: 'broll', label: 'Visuals', icon: 'image', add: 'add-pictures', change: 'change-pictures' },
  { tab: 'cover', label: 'Cover', icon: 'frame', add: 'change-cover', change: 'change-cover' },
  { tab: 'post', label: 'Post text', icon: 'script', add: 'write-post', change: 'write-post' }
]
const EXAMPLES = ['Tighten pauses', 'Yellow captions', 'Make captions smaller', 'Move captions up', 'Flip video',
  '2 words per caption', 'Quieter music', 'Loop music', 'Remove music', 'Cut "your phrase"', 'Zoom on "your phrase"',
  'Replace "before" with "after"', 'Add title "My reel"', 'Write a post']

export function Reel({ slug, go, fresh }: { slug: string; go: Go; fresh?: boolean }) {
  const notify = useNotify()
  const [d, setD] = useState<ProjectDetail | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [note, setNote] = useState('')
  // The running job (a note, a re-render), folded from its events (shared/live.ts). null = nothing running.
  const [job, setJob] = useState<LiveState | null>(null)
  const [drawer, setDrawer] = useState<Tab | null>(null)
  const [exporting, setExporting] = useState<'busy' | ExportResult | null>(null)
  const [phoneFirst, setPhoneFirst] = useState(false) // export straight into "Send to my phone"
  const [postDraft, setPostDraft] = useState<string | null>(null)
  const service = useEditingProvider()
  const [sending, setSending] = useState(false)
  const [needsRender, setNeedsRender] = useState(false)
  const renderId = useRef<string | null>(null)
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const [examples, setExamples] = useState(false)
  const [safe, setSafe] = useState(false)
  const completed = useRef<string | null>(null)
  const requestId = useRef(0)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [igOverlay, setIgOverlay] = useState(() => localStorage.getItem(IG_KEY) === '1')
  const [holding, setHolding] = useState(false)
  const noteBox = useRef<HTMLTextAreaElement>(null)
  // Live subtitle preview from the drawer's Subtitles tab.
  const [preview, setPreview] = useState<CaptionPreview | null>(null)
  const chatEnd = useRef<HTMLDivElement>(null)
  // pictures, GIFs and clips on the note being written (components/NoteAttachments.tsx)
  const att = useNoteAttachments(slug, notify)
  const [noteDrop, setNoteDrop] = useState(false)
  const noteDropDepth = useRef(0)

  const load = useCallback(
    async (selectLatest = false) => {
      const request = ++requestId.current
      try {
        const next = await reel.projects.get(slug)
        if (request !== requestId.current) return
        setD(next)
        if (next.job?.kind === 'rerender') renderId.current = next.job.id
        if (next.job) setJob((cur) => (cur?.jobId === next.job!.id ? cur : liveFromDetail(next.job!)))
        const latest = next.versions[next.versions.length - 1]?.n ?? null
        setSelected((cur) => (selectLatest || cur === null || !next.versions.some((v) => v.n === cur) ? latest : cur))
      } catch (e) {
        if (request !== requestId.current) return
        go({ name: 'home' })
        notify(userMessage(e), 'error')
      }
    },
    [slug, go, notify]
  )

  useEffect(() => {
    void load(true)
    const off = reel.jobs.onEvent((e) => {
      if (e.slug !== slug) return
      if (e.type === 'status' || e.type === 'reply' || e.type === 'tool') setJob((cur) => reduceLive(cur ?? EMPTY_LIVE, e))
      // a quick preview of the change: play it in the phone until the full-quality version is done
      else if (e.type === 'render' && e.draft) {
        setJob((cur) => reduceLive(cur ?? EMPTY_LIVE, e))
        void load()
      }
      else if (e.type === 'done' || e.type === 'error' || e.type === 'cancelled') {
        completed.current = e.jobId
        if (renderId.current === e.jobId) {
          setNeedsRender(e.type !== 'done')
          renderId.current = null
        } else if (e.type === 'done' && e.version != null) setNeedsRender(false)
        setJob(null)
        if (e.type === 'error') notify(e.userMessage, 'error')
        void load(e.type === 'done')
      }
    })
    return () => { requestId.current++; off() }
  }, [slug, load, notify])

  useEffect(() => {
    const box = chatEnd.current?.parentElement
    if (box) box.scrollTop = box.scrollHeight
  }, [d?.chat.length, job?.reply, job?.jobId])

  const version = d ? (d.versions.find((v) => v.n === selected) ?? d.versions[d.versions.length - 1]) : undefined
  // while a change is being made: its quick preview (a draft render), until the new version is done
  const changePreview = job?.preview?.video ?? null
  const playback = changePreview ?? version?.video ?? null
  const latest = d?.versions.at(-1)?.n
  const current = version?.n === latest
  const words = useMemo(() => {
    if (changePreview || !d) return []
    if (version?.words) return version.words
    if (!current) return []
    const byId = new Map(d.words.map((word) => [word.id, word]))
    return d.keptIds.map((id) => byId.get(id)).filter((word): word is Word => !!word)
  }, [d, version, current, changePreview])
  useEffect(() => {
    document.querySelector('.versions [aria-checked=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])

  // Each switch puts up a new <video>, and its poster fetches and decodes the full-size cover again unless the image
  // is still loaded in the page. Holding every cover shown here keeps it loaded, so switching back does neither.
  const covers = useRef(new Map<string, HTMLImageElement>())
  useEffect(() => {
    const url = version?.cover
    if (!url || covers.current.has(url)) return
    const img = new Image()
    img.src = url
    covers.current.set(url, img)
  }, [version?.cover])

  const doExport = useCallback(async (toPhone = false) => {
    if (!version || job || sending || exporting || drawer || postDraft !== null || confirmDelete) return
    video?.pause()
    setPhoneFirst(toPhone)
    setExporting('busy')
    try {
      setExporting(await reel.projects.exportVersion(slug, version.n))
    } catch (e) {
      setExporting(null)
      notify(userMessage(e), 'error')
    }
  }, [version, job, sending, exporting, drawer, postDraft, confirmDelete, slug, notify, video])

  // Cmd/Ctrl+E and File > Export.
  useEffect(() => {
    const fn = () => void doExport()
    window.addEventListener(EXPORT_EVENT, fn)
    return () => window.removeEventListener(EXPORT_EVENT, fn)
  }, [doExport])

  if (!d) return <div className="page"><Spinner /></div>

  const editable = current && !job && !sending
  const connect = () => go({ name: 'connect', back: { name: 'reel', slug } })
  // What each version changed, from the chat ("Version 3: bigger yellow subtitles."), for the button tooltips.
  const versionNote = new Map<number, string>()
  for (const m of d.chat) if (m.from === 'editor' && m.version) versionNote.set(m.version, m.text)

  const send = async () => {
    const text = note.trim()
    const files = att.chips
    if ((!text && !files.length) || att.busy || !editable) return
    setSending(true)
    setNote('')
    att.clear()
    try {
      const r = await reel.projects.note(slug, text, files.length ? files.map((f) => f.asset) : undefined)
      if (r.jobId && completed.current !== r.jobId) setJob((cur) => (cur?.jobId === r.jobId ? cur : { ...EMPTY_LIVE, jobId: r.jobId, message: 'Reading your note' }))
      await load()
    } catch (e) {
      setNote(text)
      att.restore(files)
      notify(userMessage(e), 'error')
    } finally {
      setSending(false)
    }
  }
  const canSend = (!!note.trim() || att.chips.length > 0) && editable && !att.busy
  // Files dropped on the note box are attached to the note. The window-wide drop (App.tsx: a video makes
  // a new reel) must not see them, so the drop stops here; App clears its overlay on NOTE_DROP_DONE.
  const noteDropProps = {
    'data-note-drop': true,
    onDragEnter: (e: React.DragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return
      e.preventDefault()
      noteDropDepth.current++
      setNoteDrop(true)
    },
    onDragOver: (e: React.DragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = !editable ? 'none' : 'copy'
    },
    onDragLeave: () => {
      noteDropDepth.current = Math.max(0, noteDropDepth.current - 1)
      if (!noteDropDepth.current) setNoteDrop(false)
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      noteDropDepth.current = 0
      setNoteDrop(false)
      window.dispatchEvent(new Event(NOTE_DROP_DONE))
      if (!editable) return
      att.onDropFiles(e.dataTransfer)
    }
  }

  const rename = async () => {
    const t = (renaming ?? '').trim()
    setRenaming(null)
    if (!t || t === d.title) return
    try {
      await reel.projects.update(slug, { title: t })
      await load()
    } catch (e) {
      notify(userMessage(e), 'error')
    }
  }

  // A manual edit is written before rendering. Keep the last video playable and offer a
  // retry if the new version could not start, or if a running render was interrupted.
  const rerender = async (change = '', message = 'Making a new version with your changes') => {
    setNeedsRender(false)
    setDrawer(null)
    setPreview(null)
    setSending(true)
    try {
      const r = await reel.projects.rerender(slug, change, message)
      if (completed.current !== r.jobId) {
        renderId.current = r.jobId
        setJob((cur) => (cur?.jobId === r.jobId ? cur : { ...EMPTY_LIVE, jobId: r.jobId, message }))
      }
    } catch (e) {
      setNeedsRender(true)
      notify(userMessage(e), 'error')
    } finally {
      setSending(false)
    }
  }

  const savePost = async (text: string, quiet = false): Promise<boolean> => {
    const caption = text.trim()
    if (caption === (d.project.post?.caption ?? '').trim()) return true
    try {
      await reel.projects.update(slug, { post: { hashtags: [], keywords: [], ...(d.project.post ?? {}), caption } })
      await load()
      if (!quiet) notify(caption ? 'Saved. Copy it when you post.' : 'Post caption cleared.')
      return true
    } catch (e) {
      notify(userMessage(e), 'error')
      return false
    }
  }

  const runAction = (a: ChatAction, messageId: string) => {
    if (a === 'remember-yes' || a === 'remember-no') {
      reel.style
        .answer(slug, messageId, a === 'remember-yes')
        .then(() => load())
        .catch((e) => notify(userMessage(e), 'error'))
    } else if (a === 'connect') connect()
    else setDrawer(ACTION_TAB[a] ?? 'cut')
  }

  const originalAt = (at: number) => {
    if (!version?.words || !current || changePreview || d.project.sources?.length !== 1) return 0
    const word = version.words.find((w) => w.e >= at)
    const source = word && d.words.find((w) => w.id === word.id)
    return word && source ? Math.max(0, source.s + at - word.s) : 0
  }
  const format = d.project.format
  const fps = format?.fps ?? 30
  const captionSample = drawer === 'captions' ? preview : null
  const original = captionSample
    ? rawFrame(captionSample.source, d.project.sources?.[0]?.id, d.sourceVideo, d.sourceVideos)
    : d.sourceVideo
  const phoneDisabled = !!drawer || !version || !!job || sending
  return (
    <div className={`page reel-page${fresh ? ' fresh' : ''}`}>
      <header className="reel-head">
        <button className="icon-btn" onClick={() => go({ name: 'home' })} aria-label="My videos" title="My videos">
          <Icon name="back" />
        </button>
        <div className="project-title">
          {renaming === null ? (
            <div className="row">
              <h1 className="reel-title ellipsis" title={d.title} onDoubleClick={() => { if (!job) setRenaming(d.title) }} data-testid="title">{d.title}</h1>
              <button className="icon-btn" onClick={() => setRenaming(d.title)} disabled={!!job} aria-label="Rename" title="Rename" data-testid="rename">
                <Icon name="pencil" size={14} />
              </button>
            </div>
          ) : (
            <input className="input" autoFocus value={renaming} aria-label="Video name" onChange={(e) => setRenaming(e.target.value)}
              onFocus={(e) => e.target.select()} onBlur={() => void rename()} onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null) }
              }} data-testid="title-input" />
          )}
        </div>
        {d.versions.length > 0 && (
          <div className="versions" data-testid="versions" role="radiogroup" aria-label="Versions">
            {d.versions.map((v, index) => (
              <button key={v.n} role="radio" aria-checked={v.n === version?.n} tabIndex={v.n === version?.n ? 0 : -1}
                disabled={!!job || !!drawer} onClick={() => setSelected(v.n)} title={versionNote.get(v.n)}
                onKeyDown={(e) => {
                  const shift = ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : 0
                  if (!shift) return
                  e.preventDefault()
                  const next = (index + shift + d.versions.length) % d.versions.length
                  setSelected(d.versions[next].n)
                  e.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
                }}>
                {v.n === 0 ? 'Preview' : 'Version ' + v.n}
              </button>
            ))}
          </div>
        )}
        <span className="spacer" />
        {job && <span className="export-wait muted-sm" data-testid="export-wait"><Spinner /> Rendering</span>}
        <button className="btn phone-btn" onClick={() => void doExport(true)} disabled={phoneDisabled}
          data-testid="send-to-phone-reel" aria-label="Send to my phone" title="Send to my phone"><Icon name="phone" size={17} /></button>
        <button className="btn primary" onClick={() => void doExport()} disabled={phoneDisabled} data-testid="export"
          title={job ? 'Wait for this version to finish' : drawer ? 'Close the adjustments panel before exporting' : 'Export this version'}>
          <Icon name="upload" size={16} stroke={2} /> {d.versions.length > 1 && version ? 'Export Version ' + version.n : 'Export'}
        </button>
        <MoreMenu label="More for this video" items={[
          { label: 'Rename', run: () => setRenaming(d.title), disabled: !!job },
          { label: 'Render current settings', run: () => void rerender(), disabled: !editable || !!drawer, testid: 'render-again' },
          { label: 'Show project folder', run: () => void reel.app.openFolder(d.dir).catch((e) => notify(userMessage(e), 'error')) },
          { label: 'Delete this video…', run: () => setConfirmDelete(true), danger: true, disabled: !!job || !!drawer, testid: 'delete' }
        ]} />
      </header>
      <div className={drawer ? 'workbench editing' : 'workbench'}>
        {!drawer && <Transcript words={words} timed={!!version?.words} video={video} editable={editable} onEdit={() => setDrawer('cut')} />}
        <div className="viewer">
          <div className="stage">
            <PhonePlayer
              key={playback ?? 'none'} src={playback} poster={version?.cover}
              autoPlayMuted={!!changePreview || (fresh && current)}
              subtitle={captionSample} still={captionSample ? original : null} stillAt={captionSample?.at}
              stillMirrored={captionSample?.mirrored}
              instagram={igOverlay} safeArea={safe} caption={d.project.post?.caption}
              original={original} holdingOriginal={holding} originalAt={captionSample ? () => captionSample.at : originalAt}
              onVideo={setVideo} dragFile={version && !version.draft && !changePreview ? version.videoPath : null}
            />
            {changePreview && <span className="stage-label" data-testid="change-preview">Draft preview</span>}
            {captionSample && <span className="stage-label">{captionSample.text ? 'Caption preview' : 'Captions off'}</span>}
          </div>
          <div className="phone-tools">
            <button className="tool" aria-pressed={safe} onClick={() => setSafe(!safe)}
              title="Show suggested safe margins for vertical video" data-testid="safe-toggle"><Icon name="safe" size={15} /> Safe area</button>
            <button className="tool" aria-pressed={igOverlay} onClick={() => {
              localStorage.setItem(IG_KEY, igOverlay ? '0' : '1')
              setIgOverlay(!igOverlay)
            }} title="Preview where Instagram controls may cover the video" data-testid="ig-toggle">
              <Icon name="instagram" size={15} /> Instagram
            </button>
            {original && (
              <button className="tool" aria-pressed={holding} onPointerDown={() => setHolding(true)}
                onPointerUp={() => setHolding(false)} onPointerLeave={() => setHolding(false)}
                onPointerCancel={() => setHolding(false)} onBlur={() => setHolding(false)}
                onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && setHolding(true)}
                onKeyUp={() => setHolding(false)} title={captionSample ? 'Hold to play this take' : 'Hold to play the unedited first take'} data-testid="hold-original">
                <Icon name="compare" size={15} /> Hold original
              </button>
            )}
          </div>
        </div>
        {drawer ? (
          <ShowMeHow
            d={d} initialTab={drawer} version={version ?? null} video={video}
            onClose={() => { setDrawer(null); setPreview(null) }}
            onChanged={() => load()}
            onRerender={(change, label) => rerender(change, label ?? CHANGE_LABEL[drawer])}
            onPreview={setPreview} onTab={setDrawer}
          />
        ) : (
          <aside className="inspector" aria-label="Editing tools">
            {current ? (
              <section className="did" data-testid="what-i-did">
                <header className="section-heading">
                  <h2>Adjustments</h2><span className="spacer" />
                  <span className="muted-sm">{format?.width ?? 1080} × {format?.height ?? 1920} · {fps} fps</span>
                </header>
                {needsRender && !job && <div className="banner retry-render">
                  <span>Settings saved. This preview still shows the previous render.</span>
                  <button className="btn small" onClick={() => void rerender()} disabled={!editable}>Retry</button>
                </div>}
                <div className="tools-grid" data-testid="extras">
                  {TOOLS.map((item) => {
                    const check = d.checklist.find((c) => c.key === item.tab)
                    const done = !!check?.done
                    const label = item.tab === 'cut' ? d.aiEdited ? 'Kept your best takes' : 'Cut the pauses and repeated starts' : check?.label
                    return (
                      <button key={item.tab} disabled={!editable} title={done ? [label, check?.detail].filter(Boolean).join(' · ') : 'Add ' + item.label.toLowerCase()}
                        data-testid={done ? item.change : item.add}
                        onClick={() => item.tab === 'post' ? setPostDraft(d.project.post?.caption ?? '') : setDrawer(item.tab)}>
                        <Icon name={item.icon} size={19} />
                        {item.label}
                        {done && <span className="done-mark" data-testid={'did-' + item.tab}><span className="sr-only">{label}</span></span>}
                      </button>
                    )
                  })}
                </div>
              </section>
            ) : (
              <section className="did stack">
                <h2>Viewing Version {version?.n}</h2>
                <p className="muted">Export this version or go to the latest one to make changes.</p>
                <button className="btn" onClick={() => setSelected(latest ?? null)}>Go to Version {latest}</button>
              </section>
            )}
            <section className="notes-panel">
              <header className="section-heading">
                <h2>Edit notes</h2>
                <span className="spacer" />
                <button className="link" disabled={!editable} onClick={() => setExamples(true)} data-testid="note-examples">Examples</button>
              </header>
              <div className="chat" data-testid="chat" role="log" aria-label="Editing history">
                {d.chat.length === 0 && !job && <p className="muted-sm">Type a change below, or choose a tool above.</p>}
              {d.chat.map((m) => (
                <div key={m.id} className={`bubble ${m.from}`} data-testid={`bubble-${m.from}`}>
                  {m.attachments?.length ? (
                    <div className="bubble-attachments" data-testid="bubble-attachments">
                      {m.attachments.map((a) => (
                        <AttachmentThumb key={a.asset} a={a} size="bubble" />
                      ))}
                    </div>
                  ) : null}
                  {m.text}
                  {m.from === 'editor' && m.actions?.length ? (
                    <div className="bubble-actions">
                      {m.actions.map((a) => (
                        <button
                          key={a}
                          className={`btn small${a === 'connect' ? '' : ' primary'}`}
                          onClick={() => runAction(a, m.id)}
                          disabled={!editable && a !== 'connect'}
                          data-testid={`action-${a}`}
                        >
                          {ACTION_LABELS[a]}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
              {job?.reply && (
                // a fast note's reply, known before its render is done; the saved copy replaces it at the end
                <div className="bubble editor reply-pending" data-testid="bubble-reply">
                  {job.reply}
                </div>
              )}
              <div ref={chatEnd} />
            </div>

              {job && <div className="job-progress" data-testid="note-progress" role="status">
                <div className="row">
                  {job.thinking ? <Thinking /> : <Spinner />}
                  <span className="spacer">{job.message}</span>
                  <button className="link" onClick={() => job.jobId && reel.jobs.cancel(job.jobId)}>Stop</button>
                </div>
                <Progress pct={job.overall} label={job.message} />
                <span className="muted-sm" data-testid="note-time-left">{timeLeftWords(job) ?? ''}</span>
              </div>}
              <div className={`note-drop${noteDrop ? ' over' : ''}`} {...noteDropProps} data-testid="note-drop">
                {noteDrop && <div className="note-drop-hint">Drop to attach to your note</div>}
                <AttachmentChips chips={att.chips} busy={att.busy} onRemove={(a) => void att.remove(a)} />
                <div className="composer">
                  <textarea className="composer-input" rows={2} ref={noteBox}
                    placeholder={service ? 'Tell your editor what to change…' : 'Try “Tighten pauses” or “Yellow captions”'}
                    aria-label="Note for your editor" value={note} onChange={(e) => setNote(e.target.value)} onPaste={att.onPaste}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        void send()
                      }
                    }}
                    disabled={!editable} data-testid="note-input" />
                  <div className="row">
                    <button className="icon-btn attach-btn" onClick={att.choose} disabled={!editable} aria-label="Attach a picture or a clip"
                      title="Attach a picture or a clip" data-testid="note-attach"><Icon name="paperclip" size={18} /></button>
                    <span className="spacer" />
                    <span className="composer-mode" title={service === 'Claude API' ? 'Anthropic bills API usage separately.' : undefined}>
                      <Icon name={service ? 'sparkles' : 'lock'} size={13} />
                      {service === 'Claude API' ? 'Claude API · Paid' : service ?? 'Local'}
                    </span>
                    <button className={`btn small${canSend ? ' primary' : ''}`} onClick={() => void send()} disabled={!canSend}
                      data-testid="send" aria-label="Send" title="Send note (Enter)">
                      {sending ? <Spinner /> : <Icon name="send" size={15} />}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </aside>
        )}
      </div>
      {playback && <Timeline key={playback} video={video} src={playback} poster={version?.cover} fps={fps} words={version?.words ? words : []} locked={!!captionSample || holding} />}
      {postDraft !== null && <Modal onClose={() => setPostDraft(null)} testid="post-editor" wide>
        <h2>Post caption</h2>
        <p className="muted">This text goes under your post. It won’t appear in the video.</p>
        <textarea className="textarea" data-autofocus value={postDraft} aria-label="Post caption" placeholder="Write your post…" data-testid="post-input"
          onChange={(e) => setPostDraft(e.target.value)} />
        <div className="row">
          <button className="btn ghost" onClick={() => setPostDraft(null)}>Cancel</button>
          <span className="spacer" />
          <button className="btn primary" onClick={async () => {
            if (await savePost(postDraft)) setPostDraft(null)
          }} data-testid="post-save">Save post caption</button>
        </div>
      </Modal>}
      {examples && <Modal onClose={() => setExamples(false)} testid="note-help" wide>
        <div className="row">
          <h2>Try an edit</h2><span className="spacer" />
          <button className="icon-btn" aria-label="Close" onClick={() => setExamples(false)}><Icon name="x" /></button>
        </div>
        <p className="muted">Choose a command, adjust the wording, then press Enter to apply it. Join changes with “and”.</p>
        <div className="row wrap suggestions">
          {EXAMPLES.map((example) => <button key={example} onClick={() => {
            setNote(example)
            setExamples(false)
            requestAnimationFrame(() => {
              noteBox.current?.focus()
              const start = example.indexOf('"')
              if (start >= 0) noteBox.current?.setSelectionRange(start + 1, example.indexOf('"', start + 1))
            })
          }}>{example}</button>)}
        </div>
        <p className="muted-sm">Attach a picture or clip and type “Show this when I say …” with a phrase from the transcript.</p>
      </Modal>}
      {confirmDelete && (
        <Confirm
          title="Delete this video?"
          body="This removes all its versions from Reel Editor. Anything you exported stays in Finished videos."
          yes="Delete"
          no="Keep it"
          danger
          onNo={() => setConfirmDelete(false)}
          onYes={async () => {
            try {
              await reel.projects.remove(slug)
              go({ name: 'home' })
            } catch (e) {
              setConfirmDelete(false)
              notify(userMessage(e), 'error')
            }
          }}
        />
      )}

      {exporting && <ExportDialog result={exporting} phoneFirst={phoneFirst} onClose={() => setExporting(null)} hashtags={current ? d.project.post?.hashtags : undefined}
        onSaveCaption={current ? (t) => savePost(t, true) : undefined} />}
    </div>
  )
}
