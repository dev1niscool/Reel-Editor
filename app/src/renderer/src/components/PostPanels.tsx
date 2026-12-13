import { useEffect, useRef, useState } from 'react'
import type { ProjectDetail, ProjectJson, VersionInfo } from '../../../shared/api'
import { useNotify } from '../App'
import { reel, userMessage } from '../api'
import { Icon } from './icons'
import { timecode } from './Timeline'

type Cover = NonNullable<ProjectJson['cover']>
type Post = NonNullable<ProjectJson['post']>

export function CoverPanel({ d, cover, version, change }: {
  d: ProjectDetail; cover?: Cover; version: VersionInfo | null; change: (v: Cover, field?: string) => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const first = d.project.sources?.[0]
  const [duration, setDuration] = useState(first?.duration ?? 0)
  const [unavailable, setUnavailable] = useState(false)
  const fps = d.project.format?.fps || 30
  const at = cover?.source === first?.id ? Number(cover?.atSourceTime ?? 0) : 0
  const setTime = (t: number, field?: string) => change({
    text: cover?.text ?? null, source: first?.id ?? 's1', atSourceTime: Math.max(0, Math.min(duration - 1 / fps, t))
  }, field)
  useEffect(() => {
    if (video.current && duration) video.current.currentTime = at
  }, [at, duration])
  return (
    <div className="cover-choices">
      <div className="cover-frame">
        {d.sourceVideo && !unavailable ? (
          <video ref={video} muted playsInline preload="auto" src={d.sourceVideo} className={first?.mirror ? 'mirrored' : ''}
            onLoadedMetadata={(e) => { e.currentTarget.currentTime = at; setDuration(e.currentTarget.duration) }}
            onError={() => setUnavailable(true)} />
        ) : version?.cover && <img src={version.cover} alt="Saved cover" />}
        {cover?.text && !unavailable && <span>{cover.text}</span>}
      </div>
      <div className="stack">
        <h3>Cover frame</h3>
        <p className="muted-sm">Choose a moment from the first take. The final cover is rendered at export resolution.</p>
        <input type="range" className="slider" aria-label="Moment for your cover" min="0" max={Math.max(0, duration - 1 / fps)}
          step={1 / fps} value={at} onChange={(e) => setTime(Number(e.target.value), 'cover-time')} />
        <div className="row">
          <button className="icon-btn" onClick={() => setTime(at - 1 / fps)} disabled={at <= 0} aria-label="Earlier cover frame"><Icon name="previousFrame" /></button>
          <span className="source-time">{timecode(at, true)}</span>
          <button className="icon-btn" onClick={() => setTime(at + 1 / fps)} disabled={at >= duration - 1 / fps} aria-label="Later cover frame"><Icon name="nextFrame" /></button>
        </div>
        <label htmlFor="cover-label" className="field-label">Words on the cover</label>
        <input className="input" id="cover-label" placeholder="Optional title" value={cover?.text ?? ''}
          onChange={(e) => change({ ...(cover ?? { source: first?.id ?? 's1', atSourceTime: 0 }), text: e.target.value || null }, 'cover-copy')} />
      </div>
    </div>
  )
}

function formatHashtags(text: string) {
  return text.split(/[\s,]+/).map((item) => item.replace(/^#+/, '')).filter(Boolean)
}

export function PostPanel({ post, change }: { post?: Post; change: (v: Post, field?: string) => void }) {
  const notify = useNotify()
  const current = post ?? { caption: '', hashtags: [], keywords: [] }
  const tags = current.hashtags ?? []
  const hashtags = tags.map((h) => h.startsWith('#') ? h : '#' + h).join(' ')
  const [raw, setRaw] = useState(hashtags)
  const recent = useRef(current.hashtags)
  useEffect(() => {
    if (current.hashtags !== recent.current) setRaw(hashtags)
    recent.current = current.hashtags
  }, [current.hashtags, hashtags])
  const copy = async (text: string) => {
    try { await reel.app.copyText(text); notify('Copied.') }
    catch (e) { notify(userMessage(e), 'error') }
  }
  return (
    <div className="stack">
      <label className="field-label" htmlFor="post-text">Post caption</label>
      <p className="muted-sm">This text appears under your post. It won’t appear in the video.</p>
      <textarea className="textarea" id="post-text" value={current.caption}
        onChange={(e) => change({ ...current, caption: e.target.value }, 'post-copy')} />
      <label className="field-label" htmlFor="post-tags">Hashtags</label>
      <input className="input" id="post-tags" value={raw} placeholder="#reels #tips"
        onChange={(e) => {
          setRaw(e.target.value)
          const next = formatHashtags(e.target.value)
          recent.current = next
          change({ ...current, hashtags: next }, 'post-tags')
        }} onBlur={() => setRaw(hashtags)} />
      <div className="row wrap">
        <button className="btn small" disabled={!current.caption} onClick={() => copy(current.caption)}>Copy caption</button>
        <button className="btn small" disabled={!hashtags} onClick={() => copy(hashtags)}>Copy hashtags</button>
        <button className="btn small" disabled={!current.caption || !hashtags}
          onClick={() => copy([current.caption, hashtags].join('\n\n'))}><Icon name="copy" size={14} /> Copy both</button>
      </div>
    </div>
  )
}
