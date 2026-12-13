import { test, expect } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { BASE, launch, passFirstRun, shot } from './helpers'

function profile() {
  const base = mkdtempSync(join(BASE,'style-'))
  return {
    REELEDITOR_ROOT:join(base, 'Reel Editor'), REELEDITOR_USER_DATA:join(base,'user'),
    REELEDITOR_MODELS_DIR:join(base,'models'), REELENGINE_MODEL:''
  }
}

test('choose a speech model and first cut at a compact size without installing or sending anything', async () => {
  const env = profile()
  const {app,page} = await launch(env)
  const id = (name:string) => page.getByTestId(name)
  const errors: string[] = []
  const external: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', req => { if (/^(?:https?|wss?):/i.test(req.url())) external.push(req.url()) })
  try {
    await page.setViewportSize({width:1024,height:700})
    await id('get-started').click()
    await expect(id('model-choice').locator('option')).toHaveCount(4)
    await id('model-choice').selectOption('tiny.en')
    await expect(id('model-choice')).toHaveValue('tiny.en')
    await expect(id('model-details')).toContainText(join(env.REELEDITOR_MODELS_DIR,'tiny.en'))
    expect(await page.evaluate(() => window.reel.model.status())).toMatchObject({installed:false,downloading:false,name:'tiny.en'})
    await id('later').click()
    await id('skip').click()
    await id('new-video').click()
    await expect(id('cut-style-story')).toBeChecked()
    await expect(id('match-score')).toBeChecked()
    await page.getByText('Natural', {exact:true}).click()
    await expect(id('cut-style-natural')).toBeChecked()
    await page.keyboard.press('ArrowRight')
    await expect(id('cut-style-story')).toBeChecked()
    await page.keyboard.press('ArrowRight')
    await expect(id('cut-style-punchy')).toBeChecked()
    await id('match-score').uncheck()
    await expect(id('match-score')).not.toBeChecked()
    await expect(id('model-choice')).toHaveValue('tiny.en')
    await expect(id('drop-zone')).toBeInViewport({ratio:.65})
    const malformed = await page.evaluate(() => window.reel.projects
      .create([],{style:'unknown' as 'story',score:true}).then(()=>null,err=>err.code))
    expect(malformed).toBe('BAD_FIRST_CUT')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024)
    await shot(page,'first-cut')
    expect(external).toEqual([])
    expect(errors).toEqual([])
  } finally { await app.close() }
})

test('preview animated words in the editable desktop sample with reduced motion', async () => {
  const {app,page} = await launch(profile())
  const id = (name:string) => page.getByTestId(name)
  try {
    await page.emulateMedia({reducedMotion:'reduce'})
    await passFirstRun(page)
    await id('open-demo').first().click()
    await id('spoken-word').filter({hasText:/jackets/i}).click()
    await expect.poll(() => page.locator('video').first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(3.7)
    await id('change-captions').click()
    await expect(id('sub-preview')).toHaveText(/OUR JACKETS/i)
    await expect(id('cap-cue')).toHaveText(/5 of /)
    await expect(id('cap-highlight')).not.toBeChecked()
    await id('cap-highlight').check()
    await expect(id('caption-active-word')).toHaveCount(1)
    await id('cap-pop').check()
    await expect(id('sub-preview')).toHaveAttribute('data-pop','true')
    await expect(id('cap-replay')).toBeEnabled()
    const word = await id('caption-active-word').innerText()
    await id('cap-replay').click()
    await expect(id('caption-active-word')).not.toHaveText(word)
    await id('cap-prev').click()
    await expect(id('sub-preview')).toHaveText(/SOAKED THROUGH BOTH/i)
    await id('cap-next').click()
    await expect(id('sub-preview')).toHaveText(/OUR JACKETS/i)
    await shot(page,'caption-style')
    await id('cap-highlight').uncheck()
    await expect(id('caption-active-word')).toHaveCount(0)
    await expect(id('cap-pop')).toBeChecked()
  } finally { await app.close() }
})
