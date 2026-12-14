import { test, expect, type Page } from '@playwright/test'
import { promises as fs, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { BASE, launch, passFirstRun, shot } from './helpers'

function profile() {
  const dir = mkdtempSync(join(BASE, 'project-'))
  return { REELEDITOR_ROOT: join(dir, 'Zoë Müller', 'Reel Editor'), REELEDITOR_USER_DATA: join(dir, 'user data'),
    REELEDITOR_MODELS_DIR:join(dir, 'models'), REELEDITOR_PHONE_HOST:'127.0.0.1' }
}

async function openDemo(page: Page) {
  await passFirstRun(page)
  await page.getByTestId('open-demo').first().click()
  await expect(page.getByTestId('title')).toHaveText('Chasing daylight')
  await expect(page.getByTestId('timeline-play')).toBeEnabled()
  await expect(page.getByTestId('export')).toBeEnabled()
}

test('the offline first run opens an editable sample, exports five files, and reopens the project', async () => {
  const env = profile()
  const {app,page} = await launch(env)
  const external: string[] = []
  const errors: string[] = []
  page.on('request', req => { if (/^(?:https?|wss?):/.test(req.url())) external.push(req.url()) })
  page.on('pageerror', err => errors.push(err.message))
  try {
    await expect(page.getByTestId('get-started')).toBeVisible()
    await shot(page,'welcome')
    await openDemo(page)
    const id = (s:string) => page.getByTestId(s)
    await expect(id('sidebar-connect')).toHaveText('Local mode')
    expect(await page.evaluate(() => window.reel.ai.active())).toMatchObject({ id:'none' })
    expect(await page.evaluate(() => window.reel.model.status())).toMatchObject({installed:false,downloading:false})
    expect(await page.evaluate(() => window.reel.update.status())).toMatchObject({enabled:false,checkedAt:null})
    await id('timeline-play').click()
    await expect.poll(() => page.locator('video').first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.2)
    await id('timeline-play').click()
    await id('safe-toggle').click()
    await expect(id('safe-area')).toBeVisible()
    await id('safe-toggle').click()
    await id('ig-toggle').click()
    await expect(id('ig-overlay')).toBeVisible()
    await id('ig-toggle').click()
    await id('spoken-word').filter({hasText:'coast'}).first().click()
    await expect.poll(() => page.locator('video').first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(10)
    await expect.poll(() => page.locator('video').first().evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false)
    await expect(page.locator('canvas.filmstrip')).toHaveAttribute('data-ready', 'true',{timeout:60000})
    await shot(page, 'studio')
    await id('export').click()
    await expect(id('export-saved')).toBeVisible()
    await expect(id('show-srt')).toBeVisible()
    await expect(id('show-vtt')).toBeVisible()
    const files = await fs.readdir(join(env.REELEDITOR_ROOT,'Library','Exports'))
    expect(files).toHaveLength(5)
    expect(files).toContain('Chasing daylight - Version 1.mp4')
    await shot(page,'export')
    await id('send-to-phone').click()
    await expect(id('phone-consent')).toBeVisible()
    await expect(id('phone-qr')).toHaveCount(0)
    await id('phone-start').click()
    await expect(id('phone-qr')).toBeVisible()
    const link = await id('phone-qr').getAttribute('data-url')
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/$/)
    expect((await fetch(new URL(link!).origin + '/')).status).toBe(404)
    const movie = await fetch(link+'video.mp4',{headers:{Range:'bytes=0-1023'}})
    expect(movie.status).toBe(206)
    expect((await movie.arrayBuffer()).byteLength).toBe(1024)
    await expect(id('phone-sent')).toBeVisible()
    await id('phone-done').click()
    await expect.poll(() => fetch(link!).then(() => false,() => true)).toBe(true)
    expect(external).toEqual([])
    expect(errors).toEqual([])
  } finally { await app.close() }
  const again = await launch(env)
  try {
    await expect(again.page.getByTestId('project-card')).toHaveCount(1)
    await again.page.getByTestId('project-card').click()
    await expect(again.page.getByTestId('timeline')).toBeVisible()
  } finally { await again.app.close() }
})

test('component disclosure, blocked silent activation, no install on check, and no shell access', async () => {
  const env = profile()
  const {app,page} = await launch(env)
  try {
    await passFirstRun(page)
    await page.getByTestId('nav-settings').click()
    await expect(page.getByTestId('check-updates')).not.toBeChecked()
    await expect(page.getByTestId('check-codex')).toBeVisible()
    const details = await page.evaluate(() => window.reel.app.components())
    expect(details.map(x => x.name)).toEqual(expect.arrayContaining(['Electron','Python','FFmpeg','FFprobe']))
    expect(details.every(x => x.destination && x.source.startsWith('https://'))).toBe(true)
    await page.getByTestId('check-codex').click()
    await expect(page.getByTestId('install-codex')).toBeVisible()
    const info = await page.evaluate(() => window.reel.ai.installInfo())
    expect(info?.installed).toBe(false)
    expect(info?.destination.startsWith(env.REELEDITOR_USER_DATA)).toBe(true)
    expect(info?.source.startsWith('https://github.com/openai/codex/releases/download/')).toBe(true)
    expect(await fs.stat(info!.destination).catch(() => null)).toBeNull()
    expect(await page.evaluate(() => window.reel.ai.setActive('codex-cli' as 'none').then(()=>false,()=>true))).toBe(true)
    expect(await page.evaluate(() => window.reel.app.setRoot('/tmp').then(()=>false,()=>true))).toBe(true)
    expect(await page.evaluate(() => 'require' in window || 'process' in window)).toBe(false)
    await shot(page,'settings')
  } finally { await app.close() }
})

test('model changes, explicit paid consent and forgetting a Claude key', async () => {
  const env = profile()
  const {app,page} = await launch(env)
  const id = (name: string) => page.getByTestId(name)
  try {
    await passFirstRun(page)
    await id('nav-settings').click()
    await expect(id('claude-billing')).toContainText(/bills API usage separately/)
    await expect(id('claude-key')).toHaveAttribute('type', 'password')
    await expect(id('codex-model')).toHaveValue('auto')
    await expect(id('claude-model')).toHaveValue('claude-haiku-5-5')
    expect(await page.evaluate(() => window.reel.ai.setActive('claude-api' as 'none').then(()=>false,()=>true))).toBe(true)
    expect(await page.evaluate(() => window.reel.ai.chooseModel('claude','unknown').then(()=>false,()=>true))).toBe(true)
    await id('claude-model').selectOption('claude-sonnet-5')
    await expect.poll(() => page.evaluate(async () => (await window.reel.ai.claudeInfo()).model)).toBe('claude-sonnet-5')
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({response:0, checkboxChecked:false})
      globalThis.fetch = async (url, init) => {
        if (init?.method !== 'GET' || String(url) !== 'https://api.anthropic.com/v1/models/claude-sonnet-5') throw Error('Unexpected request')
        return Response.json({type:'model', id:'claude-sonnet-5', lifecycle:'active'})
      }
    })
    const fixture = 'sk-ant-api03-' + 'synthetic-test-fixture'.repeat(3)
    await id('claude-key').fill(fixture)
    await id('connect-claude').click()
    await expect(id('claude-key')).toHaveValue('')
    await expect(id('claude-key')).toBeEnabled()
    expect(await page.evaluate(() => window.reel.ai.claudeInfo())).toMatchObject({saved:false})
    expect(await page.evaluate(() => window.reel.ai.active())).toMatchObject({id:'none'})
    await app.evaluate(({dialog}) => {
      dialog.showMessageBox = async () => ({response:1, checkboxChecked:false})
    })
    await id('claude-key').fill(fixture)
    await id('connect-claude').click()
    await expect(id('disconnect-claude')).toBeVisible()
    expect(await page.evaluate(() => window.reel.ai.active())).toMatchObject({id:'claude-api', detail:'claude-sonnet-5'})
    await id('disconnect-claude').click()
    await expect(id('connect-claude')).toBeVisible()
    expect(await page.evaluate(() => window.reel.ai.claudeInfo())).toMatchObject({saved:true})
    await id('forget-claude').click()
    await id('confirm-yes').click()
    await expect(id('claude-key')).toBeVisible()
    expect(await page.evaluate(() => window.reel.ai.claudeInfo())).toMatchObject({saved:false})
  } finally { await app.close() }
})

test('photo search exposes the source and keeps Google Images a separate browser action', async () => {
  const {app,page} = await launch(profile())
  const id = (key: string) => page.getByTestId(key)
  try {
    await passFirstRun(page)
    await app.evaluate(({shell}) => {
      const opened: string[] = []
      Object.assign(globalThis, {opened})
      shell.openExternal = async (url) => { opened.push(url) }
    })
    const opened = () => app.evaluate(() => (globalThis as unknown as {opened: string[]}).opened)
    await id('nav-library').click()
    await id('stock-open').click()
    await expect(id('stock-source')).toHaveValue('all')
    await expect(id('stock-source').locator('option')).toHaveCount(5)
    await expect(id('stock-google')).toBeDisabled()
    await id('stock-input').fill('Earth & moon')
    await id('stock-source').selectOption('nasa')
    await expect(page.locator('#stock-disclosure')).toContainText('NASA')
    expect(await opened()).toEqual([])
    await id('stock-google').click()
    await expect.poll(opened).toEqual(['https://www.google.com/search?udm=2&safe=active&q=Earth+%26+moon'])
    await expect(id('stock-source')).toHaveValue('nasa')
    await expect(id('stock-result')).toHaveCount(0)
  } finally { await app.close() }
})
