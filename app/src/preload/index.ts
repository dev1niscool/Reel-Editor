import type { SongProgress } from '../shared/api'
// The only bridge between the page and the main process. The page never sees Node or ipcRenderer.
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AppCommand, InstallProgress, JobEvent, ModelStatus, PhoneEvent, ProviderInfo, ReelApi, UpdateNotice, VendorInfo } from '../shared/api'

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const r = (await ipcRenderer.invoke(channel, ...args)) as
    | { ok: true; value: T }
    | { ok: false; error: { code: string; userMessage: string } }
  if (r.ok) return r.value
  throw r.error
}

function on<T>(channel: string, cb: (v: T) => void): () => void {
  const fn = (_e: unknown, v: T): void => cb(v)
  ipcRenderer.on(channel, fn)
  return () => ipcRenderer.removeListener(channel, fn)
}

const api: ReelApi = {
  app: {
    info: () => call('app:info'),
    components: () => call('app:components'),
    finishFirstRun: () => call('app:finishFirstRun'),
    openFolder: (p) => call('app:openFolder', p),
    copyText: (t) => call('app:copyText', t),
    dimTitleBar: (on) => call('app:dimTitleBar', on),
    pathForFile: (f) => webUtils.getPathForFile(f),
    chooseFolder: () => call('app:chooseFolder'),
    setRoot: (p) => call('app:setRoot', p),
    onCommand: (cb) => on<AppCommand>('app:command', cb),
    startDrag: (file) => ipcRenderer.send('app:startDrag', file)
  },
  model: {
    status: () => call('model:status'),
    select: (name) => call('model:select', name),
    download: (repair) => call('model:download', repair),
    cancel: () => call('model:cancel'),
    onProgress: (cb) => on<ModelStatus>('model:progress', cb)
  },
  ai: {
    providers: () => call('ai:providers'),
    active: () => call('ai:active'),
    setActive: (id) => call('ai:setActive', id),
    claudeInfo: () => call('ai:claudeInfo'),
    connectClaude: (key) => call('ai:connectClaude', key),
    forgetClaude: () => call('ai:forgetClaude'),
    modelOptions: () => call('ai:modelOptions'),
    chooseModel: (provider, id) => call('ai:chooseModel', provider, id),
    signOut: () => call('ai:signOut'),
    installInfo: () => call('ai:installInfo'),
    install: () => call('ai:install'),
    cancelInstall: () => call('ai:cancelInstall'),
    onInstall: (cb) => on<InstallProgress>('ai:installProgress', cb),
    vendorInstallPage: (v) => call('ai:vendorInstallPage', v),
    onChange: (cb) => on<ProviderInfo>('ai:change', cb),
    vendorStatus: (v) => call('ai:vendorStatus', v),
    vendorConnect: (v) => call('ai:vendorConnect', v),
    vendorCancel: (v) => call('ai:vendorCancel', v),
    vendorSignInAgain: (v) => call('ai:vendorSignInAgain', v),
    onVendor: (cb) => on<VendorInfo>('ai:vendor', cb)
  },
  projects: {
    demo: () => call('projects:demo'),
    list: () => call('projects:list'),
    get: (slug) => call('projects:get', slug),
    create: (files, firstCut) => call('projects:create', files, firstCut),
    resume: (slug) => call('projects:resume', slug),
    note: (slug, text, attachments) => call('projects:note', slug, text, attachments),
    update: (slug, patch) => call('projects:update', slug, patch),
    rerender: (slug, change, label) => call('projects:rerender', slug, change, label),
    exportVersion: (slug, n) => call('projects:export', slug, n),
    remove: (slug) => call('projects:remove', slug)
  },
  notes: {
    attachFiles: (slug, paths) => call('notes:attachFiles', slug, paths),
    attachData: (slug, file) => call('notes:attachData', slug, file),
    attachClipboard: (slug) => call('notes:attachClipboard', slug),
    choose: (slug) => call('notes:chooseAttachment', slug),
    remove: (slug, asset) => call('notes:removeAttachment', slug, asset)
  },
  jobs: {
    cancel: (id) => call('jobs:cancel', id),
    onEvent: (cb) => on<JobEvent>('job:event', cb)
  },
  phone: {
    start: (video, caption, address) => call('phone:start', video, caption, address),
    stop: () => call('phone:stop'),
    onEvent: (cb) => on<PhoneEvent>('phone:event', cb),
    emailSelf: (video) => call('phone:emailSelf', video),
    shareSheet: (video) => call('phone:shareSheet', video)
  },
  music: {
    analyze: (path) => call('music:analyze',path),
    search: (query) => call('music:search',query),
    openSource: (id) => call('music:openSource',id),
    importTrack: (id) => call('music:importTrack',id),
    cancel: () => call('music:cancel'),
    onProgress: (cb) => on<SongProgress>('music:progress', cb)
  },
  stock: {
    search: (query, source) => call('stock:search', query, source),
    googleImages: (query) => call('stock:googleImages', query),
    importImage: (id) => call('stock:importImage', id),
    openSource: (id) => call('stock:openSource', id)
  },
  library: {
    list: () => call('library:list'),
    add: (paths) => call('library:add', paths),
    choose: (kind) => call('library:choose', kind)
  },
  style: {
    add: (text) => call('style:add', text),
    rules: () => call('style:rules'),
    remove: (id) => call('style:remove', id),
    answer: (slug, messageId, yes) => call('style:answer', slug, messageId, yes)
  },
  script: {
    write: (idea) => call('script:write', idea)
  },
  dev: {
    renderTestAnimation: (out, full, template, params) => call('dev:renderTestAnimation', out, full, template, params)
  },
  update: {
    status: () => call('update:status'),
    check: () => call('update:check'),
    setEnabled: (on) => call('update:setEnabled', on),
    open: (url) => call('update:open', url),
    dismiss: (version) => call('update:dismiss', version),
    onChange: (cb) => on<UpdateNotice | null>('update:change', cb)
  }
}

contextBridge.exposeInMainWorld('reel', api)
