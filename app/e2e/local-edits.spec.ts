import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { promises as fs, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BASE, dropFiles, launch, passFirstRun } from './helpers'

function profile() {
  const folder = mkdtempSync(join(BASE, 'local-edit-'))
  return {
    REELEDITOR_ROOT: join(folder, 'Zoë Müller', 'Reel Editor'),
    REELEDITOR_USER_DATA: join(folder, 'user data'),
    REELEDITOR_MODELS_DIR: join(folder, 'models'),
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1'
  }
}

async function offlineSession(page: Page) {
  const requests: string[] = []
  const errors: string[] = []
  await page.route(/^https?:\/\//i, route => {
    requests.push(route.request().url())
    return route.abort()
  })
  page.on('websocket', socket => requests.push(socket.url()))
  page.on('pageerror', error => errors.push(error.message))
  await passFirstRun(page)
  await expect(page.getByTestId('sidebar-connect')).toHaveText('Local mode')
  return () => {
    expect(requests).toEqual([])
    expect(errors).toEqual([])
  }
}

async function projectFolder(root: string) {
  const projects = join(root, 'Projects')
  const dirs = (await fs.readdir(projects, {withFileTypes:true})).filter(entry => entry.isDirectory())
  expect(dirs).toHaveLength(1)
  return join(projects, dirs[0].name)
}

async function digest(file: string) {
  const bytes = await fs.readFile(file)
  expect(bytes.length).toBeGreaterThan(0)
  return createHash('sha256').update(bytes).digest('hex')
}

const renderTimeout = 240_000

test('a local note makes a new cut, and exporting the earlier version preserves its video and subtitles', async () => {
  const env = profile()
  const {app, page} = await launch(env)
  try {
    const checkOffline = await offlineSession(page)
    await page.getByTestId('open-demo').first().click()
    await expect(page.getByTestId('title')).toHaveText('Chasing daylight')
    const original = page.getByRole('radio', {name:'Version 1', exact:true})
    const revised = page.getByRole('radio', {name:'Version 2', exact:true})
    const spoken = page.getByTestId('spoken-word')
    const jackets = spoken.filter({hasText:/jackets/i})
    const note = page.getByTestId('note-input')
    const exportButton = page.getByTestId('export')
    await expect(original).toBeChecked()
    await expect(jackets).toHaveCount(1)
    const initialWords = await spoken.count()
    const dir = await projectFolder(env.REELEDITOR_ROOT)
    const v1 = join(dir, 'versions', 'v1')
    const v2 = join(dir, 'versions', 'v2')
    const originalMovie = await digest(join(v1, 'export.mp4'))
    const instruction = 'Cut "the rain had soaked through both our jackets" and yellow captions'
    await note.fill(instruction)
    await page.getByTestId('send').click()
    await expect(page.getByTestId('bubble-you')).toContainText(instruction)
    await expect(revised).toBeChecked({timeout:renderTimeout})
    await expect(exportButton).toHaveText('Export Version 2')
    await expect(note).toBeEnabled()
    await expect(jackets).toHaveCount(0)
    await expect(spoken).toHaveCount(initialWords - 8)
    await expect(page.getByTestId('timeline-play')).toBeEnabled()
    const edit = JSON.parse(await fs.readFile(join(v2, 'project.json'), 'utf8'))
    expect(edit.captions.style.color).toBe('#FFD54A')
    expect(await digest(join(v2, 'export.mp4'))).not.toBe(originalMovie)
    expect(await fs.readFile(join(v2, 'export.srt'), 'utf8')).not.toMatch(/jackets/i)

    await original.click()
    await expect(original).toBeChecked()
    await expect(spoken).toHaveCount(initialWords)
    await expect(jackets).toHaveCount(1)
    await expect(note).toBeDisabled()
    await expect(exportButton).toHaveText('Export Version 1')
    await exportButton.click()
    await expect(page.getByTestId('export-saved')).toBeVisible()
    const stem = 'Chasing daylight - Version 1'
    await expect(page.getByTestId('export-name')).toHaveText(stem + '.mp4')
    const out = join(env.REELEDITOR_ROOT, 'Library', 'Exports', stem)
    expect(await digest(out + '.mp4')).toBe(originalMovie)
    for (const extension of ['srt', 'vtt']) {
      expect(await digest(out + '.' + extension)).toBe(await digest(join(v1, 'export.' + extension)))
      expect(await fs.readFile(out + '.' + extension, 'utf8')).toMatch(/jackets/i)
    }
    expect(await digest(join(v1, 'export.mp4'))).toBe(originalMovie)
    checkOffline()
  } finally { await app.close() }
})

test('import a spoken video and make a local first cut with a preinstalled speech model', async () => {
  const modelSetting = process.env.REELEDITOR_REAL_MODELS
  test.skip(!modelSetting, 'Provide REELEDITOR_REAL_MODELS and REELEDITOR_E2E_VIDEO for the speech test.')
  const models = modelSetting === '1' ? process.env.REELEDITOR_MODELS_DIR : modelSetting
  const video = process.env.REELEDITOR_E2E_VIDEO
  if (!models || !video) throw Error('Supply a local speech models directory and REELEDITOR_E2E_VIDEO.')
  const env = {
    ...profile(),
    REELEDITOR_MODELS_DIR: resolve(models),
    REELENGINE_MODEL: process.env.REELENGINE_MODEL || 'tiny.en'
  }
  const source = resolve(video)
  const original = await digest(source)
  const {app, page} = await launch(env)
  try {
    const checkOffline = await offlineSession(page)
    expect(await page.evaluate(() => window.reel.model.status())).toMatchObject({installed:true, downloading:false})
    await page.getByTestId('new-video').click()
    await expect(page.getByTestId('drop-zone')).toBeVisible()
    await page.getByText('Punchy', {exact:true}).click()
    await expect(page.getByTestId('cut-style-punchy')).toBeChecked()
    await expect(page.getByTestId('match-score')).toBeChecked()
    await dropFiles(page, 'drop-zone', [source])
    await expect(page.getByRole('radio', {name:'Version 1',exact:true})).toBeChecked({timeout:renderTimeout})
    await expect(page.getByTestId('spoken-word').first()).toBeVisible()
    await expect(page.getByTestId('timeline-play')).toBeEnabled()
    await expect(page.getByTestId('export')).toBeEnabled()
    const dir = await projectFolder(env.REELEDITOR_ROOT)
    const words = JSON.parse(await fs.readFile(join(dir,'work','transcript.json'),'utf8')).words
    expect(words.length).toBeGreaterThan(0)
    expect(words[0].e).toBeGreaterThan(words[0].s)
    const version = join(dir,'versions','v1')
    const project = JSON.parse(await fs.readFile(join(version,'project.json'),'utf8'))
    expect(project.cut.keep.length).toBeGreaterThan(0)
    expect(project.firstCut).toEqual({style:'punchy',score:true})
    expect(project.cut.gapCap).toBe(.12)
    expect(project.captions.style).toMatchObject({maxWords:2,highlightColor:'#FFD54A',pop:true})
    expect(project.music).toMatchObject({enabled:true,loop:true,level:'under-voice'})
    expect(project.music.track).toMatch(/^Library\/Music\/(?:Afterglow|Night Drive|Paper Planes)\.mp3$/)
    expect(project.post.caption.trim()).not.toBe('')
    expect(await fs.readFile(join(version,'export.srt'),'utf8')).toContain('-->')
    expect((await fs.stat(join(version,'export.mp4'))).size).toBeGreaterThan(1024)
    expect(await digest(source)).toBe(original)
    checkOffline()
  } finally { await app.close() }
})
