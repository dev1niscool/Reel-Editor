import { useEffect, useRef, useState } from 'react'
import type { ProjectSummary } from '../../../shared/api'
import { niceDate, reel, userMessage } from '../api'
import type { Go } from '../nav'
import { Icon } from '../components/icons'
import { EmptySearch, SearchBox } from '../components/Browse'
import { PickFiles, Spinner } from '../components/ui'
import { AutomaticVisuals, useNotify, useVideoImport } from '../App'
import { VIDEO_TYPES } from './create'

const STATUS: Record<ProjectSummary['status'], string> = {
  new: 'Getting started', working: 'Rendering', ready: 'Ready', interrupted: 'Paused', failed: 'Needs attention'
}

export function DemoButton({ go, className }: { go: Go; className?: string }) {
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const notify = useNotify()
  const open = async () => {
    setBusy(true)
    try {
      const { slug } = await reel.projects.demo()
      if (mounted.current) go({ name: 'reel', slug })
    } catch (e) {
      if (mounted.current) notify(userMessage(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <button data-testid="open-demo" className={className ?? 'btn'} disabled={busy} onClick={open} title="Open Chasing daylight, a local sample you can edit">
      {busy ? <Spinner /> : <Icon name="play" size={15} />} {busy ? 'Opening sample…' : 'Try sample project'}
    </button>
  )
}

function Poster({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false)
  return !src || failed ? <Icon name="video" size={30} /> :
    <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
}

export function Home({ go }: { go: Go }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('updated')
  const [list, setList] = useState(() => localStorage.getItem('reel.list') === '1')
  const { startVideo } = useVideoImport()
  const opening = useRef<string | null>(null)
  useEffect(() => {
    let live = true
    const load = () => reel.projects.list().then((p) => live && setProjects(p)).catch((e) => live && setError(userMessage(e)))
    void load()
    const off = reel.jobs.onEvent((e) => {
      if (['done', 'cancelled', 'error', 'render'].includes(e.type)) void load()
    })
    return () => {
      live = false
      opening.current = null
      off()
    }
  }, [])

  const open = (p: ProjectSummary) => {
    opening.current = p.slug
    const show = (name: 'reel' | 'working') => {
      if (opening.current === p.slug) go({ name, slug: p.slug })
    }
    if (p.status === 'ready') go({ name: 'reel', slug: p.slug })
    else void reel.projects.get(p.slug).then(
      (d) => show(d.job?.kind === 'note' || d.job?.kind === 'rerender' || (!d.job && d.versions.length > 0) ? 'reel' : 'working'),
      () => show('working')
    )
  }

  const matches = (projects ?? []).filter((p) => p.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, undefined, { numeric: true }) :
      sort === 'created' ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt))

  const start = async (paths: string[]) => {
    setBusy(true)
    await startVideo(paths)
    setBusy(false)
  }

  return (
    <div className="page projects-page">
      <div className="page-head">
        <div><h1>Your videos</h1></div>
        {!!projects?.length && (
          <div className="row project-toolbar">
            <SearchBox label="Find a video" value={query} set={setQuery} />
            <select className="filter" aria-label="Sort videos" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="updated">Last edited</option><option value="created">Date created</option><option value="title">Title A–Z</option>
            </select>
            <div className="seg" aria-label="Display" role="group">
              {([false, true] as const).map((v) => <button key={String(v)} aria-label={v ? 'List' : 'Grid'} aria-pressed={v === list} className={v === list ? 'on' : ''} onClick={() => {
                setList(v)
                localStorage.setItem('reel.list', v ? '1' : '0')
              }}><Icon name={v ? 'list' : 'grid'} size={15} /></button>)}
            </div>
          </div>
        )}
      </div>
      <AutomaticVisuals disabled={busy} />
      {error && <div className="banner error" role="alert">{error}</div>}
      {!projects && !error && <Spinner />}
      {projects && projects.length === 0 && (
        <>
          <div className="home-intro">
            <div className="home-intro-copy">
              <h2>Make your first reel</h2>
              <p>Drop a video anywhere in this window to start. Or explore the editor with a sample you can cut and export.</p>
              <div className="row wrap">
                <PickFiles className="btn primary" label="Choose video" icon={busy ? <Spinner /> : <Icon name="import" size={17} />}
                  onFiles={start} disabled={busy} accept={VIDEO_TYPES} />
                <DemoButton go={go} />
              </div>
            </div>
            <div aria-hidden className="home-shots">
              <div></div><div></div><div><div className="frame-edges"><i /><i /><i /><i /></div></div>
              <span className="home-needle" />
            </div>
          </div>
          <h2 className="start-title">Before you edit</h2>
          <div className="home-quick">
            <button onClick={() => go({ name: 'script' })}>
              <Icon name="script" size={22} /><strong>Draft a script</strong>
              <span>Turn an idea into talking points.</span><Icon name="upRight" size={16} />
            </button>
            <button onClick={() => go({ name: 'library' })}>
              <Icon name="folder" size={22} /><strong>Import media</strong>
              <span>Add songs, photos and clips.</span><Icon name="upRight" size={16} />
            </button>
            <button onClick={() => go({ name: 'style' })}>
              <Icon name="sliders" size={22} /><strong>Set your style</strong>
              <span>Save rules for future edits.</span><Icon name="upRight" size={16} />
            </button>
          </div>
        </>
      )}
      {!!projects?.length && (
        <>
          {matches.length === 0 && <EmptySearch clear={() => setQuery('')} />}
          <div className={list ? 'project-list' : 'project-grid'} data-testid="projects">
            {matches.map((p) => (
              <button key={p.slug} className="card" onClick={() => open(p)} data-testid="project-card" title={p.title}>
                <div className="thumb">
                  <Poster key={p.thumbnail} src={p.thumbnail} />
                  <span className="thumb-open"><Icon name={p.status === 'ready' ? 'play' : 'forward'} size={18} /></span>
                </div>
                <div className="card-body">
                  <strong className="card-title ellipsis">{p.title}</strong>
                  <span className={`status ${p.status}`} data-testid="card-status">
                    {p.status === 'ready' && p.version ? `Version ${p.version}` : STATUS[p.status]}
                  </span>
                  <span className="date">{niceDate(p.updatedAt)}</span>
                </div>
              </button>
            ))}
          </div>
          <div className="page-foot">
            <p className="muted-sm">{matches.length} {matches.length === 1 ? 'video' : 'videos'}</p>
            <DemoButton go={go} className="btn ghost small" />
          </div>
        </>
      )}
    </div>
  )
}
