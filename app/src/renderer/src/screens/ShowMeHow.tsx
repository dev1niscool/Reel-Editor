import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { LibraryFile, ProjectDetail, ProjectJson, VersionInfo } from '../../../shared/api'
import { keptIds, rangesKeepingOrder } from '../../../shared/cut'
import { describeChange } from '../../../shared/describe'
import { reel, userMessage } from '../api'
import { useNotify } from '../App'
import { Confirm, IS_MAC, MOD, Spinner } from '../components/ui'
import { Icon } from '../components/icons'
import type { CaptionPreview } from '../components/captionPreview'
import { CutPanel } from '../components/CutPanel'
import { CaptionsPanel } from '../components/CaptionsPanel'
import { MusicPanel, VisualsPanel } from '../components/MediaPanels'
import { analyzeSong } from '../components/SongPreview'
import { CoverPanel, PostPanel } from '../components/PostPanels'
import { editHistory, startHistory } from './editHistory'

export type Tab = 'cut' | 'captions' | 'music' | 'broll' | 'cover' | 'post'
const TABS: { key: Tab; label: string }[] = [
  { key: 'cut', label: 'Cut' }, { key: 'captions', label: 'Captions' }, { key: 'music', label: 'Music' },
  { key: 'broll', label: 'Visuals' }, { key: 'cover', label: 'Cover' }, { key: 'post', label: 'Post text' }
]

type Props = {
  d: ProjectDetail
  version: VersionInfo | null
  video: HTMLVideoElement | null
  initialTab: Tab
  onClose: () => void
  onChanged: () => Promise<void>
  onRerender: (change: string, label?: string) => Promise<void>
  onPreview: (p: CaptionPreview | null) => void
  onTab: (t: Tab) => void
}

export function ShowMeHow({ d, version, video, initialTab: tab, onClose, onChanged, onRerender, onPreview, onTab }: Props) {
  const notify = useNotify()
  const [history, dispatch] = useReducer(editHistory, d.keptIds, startHistory)
  const [saving, setSaving] = useState(false)
  const [pendingSong, setPendingSong] = useState<ProjectJson['music']>()
  const [confirmClose, setConfirmClose] = useState(false)
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({})
  const body = useRef<HTMLDivElement>(null)
  const { kept, patch } = history.current
  const p: ProjectJson = { ...d.project, ...patch }
  const analyzing = !!pendingSong && p.music === pendingSong
  const original = useMemo(() => new Set(d.keptIds), [d.keptIds])
  const cutDirty = original.size !== kept.size || [...kept].some((id) => !original.has(id))
  const dirty = cutDirty || Object.keys(patch).some((k) => JSON.stringify(patch[k]) !== JSON.stringify(d.project[k]))
  const onlyPost = Object.keys(patch).every((k) => k === 'post') && !cutDirty
  const words = useMemo(() => d.words.filter((word) => kept.has(word.id)), [d.words, kept])
  const output = version?.n === d.version ? version.words : undefined
  const captionOrder = useMemo(() => {
    if (cutDirty) return keptIds(d.words, rangesKeepingOrder(d.words, d.project.cut?.keep, kept))
    if (!output?.length && d.keptIds.length) return d.keptIds
    return undefined
  }, [cutDirty, d, kept, output])
  const isHidden = (anchor: { from: string; to: string }) => {
    const a = d.words.findIndex((word) => word.id === anchor.from)
    const b = d.words.findIndex((word) => word.id === anchor.to)
    return a < 0 || b < 0 || !d.words.slice(Math.min(a, b), Math.max(a, b) + 1).some((word) => kept.has(word.id))
  }
  const hidden = (p.broll ?? []).filter(({ anchor }) => isHidden(anchor)).map((b) => b.id)
  const zooms = (p.zooms ?? []).filter((zoom) => {
    const anchor = (zoom as { anchor?: { from: string; to: string } })?.anchor
    return !!anchor && isHidden(anchor)
  }).length
  const effects = hidden.length + zooms
  const warning = effects === 0 ? '' : effects === 1
    ? (zooms ? 'One zoom' : 'One visual') + ' is hidden because its words were cut. Restore those words to show it.'
    : effects + ' effects are hidden because their words were cut. Restore those words to show them.'

  const set = <K extends keyof ProjectJson>(key: K, value: ProjectJson[K], field?: string) => dispatch({ type: 'set', key, value, field })
  const chooseMusic = (selection: NonNullable<ProjectJson['music']>, file: LibraryFile) => {
    set('music', selection)
    setPendingSong(selection)
    void analyzeSong(file)
      .then((info) => dispatch({ type: 'intro', selection, seconds: info.startAt }))
      .catch(() => {}) // Manual start and preview remain available in SongPreview.
      .finally(() => setPendingSong((old) => old === selection ? undefined : old))
  }
  const close = () => {
    if (!saving) {
      if (dirty) setConfirmClose(true)
      else onClose()
    }
  }
  useEffect(() => {
    tabRefs.current[tab]?.focus({ preventScroll: true })
    body.current?.scrollTo(0, 0)
    if (tab !== 'captions') onPreview(null)
  }, [tab, onPreview])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (saving || e.defaultPrevented || document.querySelector('.modal-backdrop')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        return
      }
      if (!(IS_MAC ? e.metaKey : e.ctrlKey)) return
      const k = e.key.toLowerCase()
      if (k === 'f' && tab === 'cut') {
        e.preventDefault()
        document.querySelector<HTMLInputElement>('#find-speech')?.select()
      }
      if ((e.target as HTMLElement)?.closest?.('input:not([type=checkbox],[type=range],[type=radio]),textarea,[contenteditable]')) return
      if (k === 'z' || (!IS_MAC && k === 'y')) {
        e.preventDefault()
        dispatch({ type: e.shiftKey || k === 'y' ? 'redo' : 'undo' })
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [tab, saving, dirty, onClose])

  const save = async () => {
    if (!dirty || saving || analyzing) return
    setSaving(true)
    try {
      const full: Partial<ProjectJson> = { ...patch }
      if (cutDirty) full.cut = { ...p.cut, keep: rangesKeepingOrder(d.words, d.project.cut?.keep, kept) }
      await reel.projects.update(d.slug, full)
      await onChanged()
      if (onlyPost) {
        dispatch({ type: 'saved' })
        notify('Post caption saved.')
      } else {
        const onlyFlip = !cutDirty && Object.keys(full).every((k) => k === 'sources' || k === 'post')
        const change = describeChange(d.project, patch, kept.size - original.size)
          || (patch.cut ? 'adjusted pauses' : patch.captions ? 'updated captions' : patch.broll ? 'updated visuals' : '')
        await onRerender(change, onlyFlip ? 'Flipping your video' : undefined)
      }
    } catch (e) {
      notify(userMessage(e), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <aside className="drawer" data-testid="drawer" aria-label="Edit it myself" data-unsaved={dirty || undefined}>
      <div className="drawer-head">
        <h2>Adjustments</h2>
        <span className="spacer" />
        <button className="icon-btn" disabled={saving || !history.past.length} onClick={() => dispatch({ type: 'undo' })}
          title={'Undo (' + MOD + 'Z)'} aria-label="Undo" data-testid="drawer-undo"><Icon name="undo" /></button>
        <button className="icon-btn" disabled={saving || !history.future.length} onClick={() => dispatch({ type: 'redo' })}
          title={'Redo (' + MOD + 'Shift+Z)'} aria-label="Redo" data-testid="drawer-redo"><Icon name="redo" /></button>
        <span className="separator" />
        <button className="icon-btn" disabled={saving} onClick={close} aria-label="Close" title="Close (Esc)" data-testid="drawer-close"><Icon name="x" /></button>
      </div>
      <div className="tabs" role="tablist" aria-label="Adjustment categories">
        {TABS.map((t, i) => (
          <button key={t.key} ref={(el) => { tabRefs.current[t.key] = el }} role="tab" id={'tab-' + t.key} aria-controls="controls"
            aria-selected={tab === t.key} tabIndex={tab === t.key ? 0 : -1} className={tab === t.key ? 'tab active' : 'tab'}
            onClick={() => onTab(t.key)} data-testid={'tab-' + t.key} disabled={saving}
            onKeyDown={(e) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
              e.preventDefault()
              const j = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : i + (e.key === 'ArrowLeft' ? -1 : 1)
              onTab(TABS[(j + TABS.length) % TABS.length].key)
            }}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="drawer-body" ref={body} id="controls" role="tabpanel" aria-labelledby={'tab-' + tab} inert={saving}>
        {tab === 'cut' && <CutPanel words={d.words} kept={kept} project={p} update={set}
          keep={(ids) => dispatch({ type: 'cut', kept: ids })} warning={warning} />}
        {tab === 'captions' && <CaptionsPanel captions={p.captions} words={d.words} sources={p.sources}
          output={output} order={captionOrder} video={video}
          change={(v, field) => set('captions', v, field)} onPreview={onPreview} />}
        {tab === 'music' && <MusicPanel music={p.music} change={(v) => set('music', v)} select={chooseMusic} />}
        {tab === 'broll' && <VisualsPanel d={d} list={p.broll ?? []} words={words} hidden={hidden} change={(v) => set('broll', v)} />}
        {tab === 'cover' && <CoverPanel d={d} version={version} cover={p.cover} change={(v, field) => set('cover', v, field)} />}
        {tab === 'post' && <PostPanel post={p.post} change={(v, field) => set('post', v, field)} />}
      </div>
      <div className="drawer-foot">
        <span className="muted-sm">{saving ? 'Saving…' : analyzing ? 'Finding the music start…' : dirty ? 'Unsaved edits' : 'No pending changes'}</span>
        <span className="spacer" />
        <button className="btn primary" disabled={!dirty || saving || analyzing} onClick={save} data-testid="make-version">
          {saving && <Spinner />}{onlyPost && dirty ? 'Save' : 'Make a new version'}
        </button>
      </div>
      {confirmClose && <Confirm title="Discard unsaved adjustments?" body="Only these changes will be discarded. Existing versions are safe."
        no="Keep editing" yes="Discard" danger onNo={() => setConfirmClose(false)} onYes={onClose} />}
    </aside>
  )
}
