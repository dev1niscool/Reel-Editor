// Verify a GitHub Pages mount with local media, real playback and no external requests.
import assert from 'node:assert/strict'
import { withSite } from './server.mjs'

await withSite(async (browser, base) => {
  for (const [width, height] of [[1440,900], [390,844], [320,640], [820,900]]) {
    const mobile = width <= 800
    const page = await browser.newPage({
      viewport:{width,height}, hasTouch:mobile, reducedMotion:mobile ? 'reduce' : 'no-preference'
    })
    page.setDefaultTimeout(30000)
    const errors = []
    const requests = new Set()
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    page.on('response', res => { if (res.status() >= 400) errors.push(res.status()+' '+res.url()) })
    await page.route('**/*', route => {
      const url = route.request().url()
      if (!url.startsWith(base)) { errors.push(url); return route.abort() }
      requests.add(new URL(url).pathname.split('/').at(-1))
      return route.continue()
    })
    const get = selector => page.locator(selector)
    const playing = (selector, minimum=0) => page.waitForFunction(
      ([key, start]) => {
        const v = document.querySelector(key)
        return v.readyState >= 2 && v.currentTime > start && !v.paused && !v.seeking
      }, [selector,minimum]).catch(async cause => {
        const state = await get(selector).evaluate(v => ({currentTime:v.currentTime,ready:v.readyState,
          error:v.error?.message,paused:v.paused,seeking:v.seeking,ended:v.ended}))
        throw Error('Playback stalled at '+width+'px '+selector+' '+JSON.stringify(state)+' '+errors.join(', '), {cause})
      })
    const paused = selector => page.waitForFunction(key => document.querySelector(key).paused, selector)
    const visible = key => get(key).waitFor({state:'visible'})
    const scroll = key => get(key).evaluate(e => e.scrollIntoView({behavior:'instant',block:'center'}))
    const fit = async () => {
      const wider = await page.evaluate(() => [...document.querySelectorAll(
        'h1, h2, .intro, .console, .top-actions, .platforms a, .versions, .lab, .experiment, .edit-note, footer nav'
      )].filter(n => n.getBoundingClientRect().left < -1 || n.getBoundingClientRect().right > innerWidth + 1)
        .map(n => n.className || n.nodeName))
      assert.deepEqual(wider,[], 'layout at '+width)
    }
    await page.goto(base)
    await page.evaluate(() => document.fonts.ready)
    await visible('.excerpt button:first-child')
    await fit()
    assert.equal(await get('#installers a').count(),3)
    assert.equal(await get('input[type=file],form').count(),0)
    assert.deepEqual([...requests].filter(name => /\.(mp4|mp3)$/.test(name)),[], 'No video or audio bytes on first view')
    if (mobile) {
      await get('#nav-toggle').click()
      await visible('.primary-nav')
      await page.keyboard.press('Escape')
      assert.equal(await get('#nav-toggle').getAttribute('aria-expanded'),'false')
      await get('#nav-toggle').click()
      await get('.primary-nav a[href="#features"]').click()
      assert.equal(await get('.primary-nav').isVisible(),false)
      await page.evaluate(() => scrollTo({top:0,behavior:'instant'}))
    }
    if (width === 820 || width === 320) {
      // A range input may be used before the visitor ever presses play.
      await get('#seek').focus()
      await page.keyboard.press('End')
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')
      const time = Number(await get('#seek').inputValue())
      assert.ok(time > 0 && time < 1)
      await page.waitForFunction(t => {
        const v = document.querySelector('#trailer')
        return v.paused && !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - t) < .01
      },time,{timeout:6000})
      assert.ok(![...requests].some(name=>name.endsWith('.mp3')))
    }
    if (width === 1440 || width === 390) {
      await get('.audio').click()
      assert.equal(await get('#trailer').evaluate(video => video.muted),true)
      await get('.transport').click()
      await playing('#trailer',.22)
      await visible('.front .lines .lit')
      await get('.transport').click()
      await paused('#trailer')
      await get('#seek').focus()
      await page.keyboard.press('ArrowRight')
      await get('#seek').evaluate(el => {
        el.value = '6.0'
        el.dispatchEvent(new Event('input',{bubbles:true}))
      })
      await page.waitForFunction(() => !document.querySelector('#trailer').seeking)
      assert.equal(await get('.readout output').textContent(),'00:06')
      await get('.audio').click()
      const side = get('[data-jump="4.4"]')
      // The video may already be decoded when Chrome starts fetching the soundtrack.
      // Require a successful response from the actual first-party music asset.
      const music = page.waitForResponse(base+'assets/music/afterglow.mp3')
      await side.press('Enter')
      await playing('#trailer',4.4)
      assert.ok((await music).ok())
      await get('#watch').click()
      await visible('#cinema[open]')
      await paused('#trailer')
      await playing('#tour',.05)
      const cue = await get('#tour').evaluate(async v => {
        const track = v.textTracks[0]
        track.mode = 'showing'
        v.currentTime = 19.6
        await new Promise(resolve => v.addEventListener('seeked',resolve,{once:true}))
        return v.duration
      })
      assert.ok(cue >= 30 && cue < 33)
      await page.waitForFunction(() => document.querySelector('#tour').textTracks[0].cues?.length === 2)
      await get('.close').click()
      await paused('#tour')
      await scroll('.lab')
      await get('.excerpt button').nth(5).click()
      await playing('#example',2)
      await get('#shorten').click()
      assert.equal(await get('#shorten').getAttribute('aria-pressed'),'false')
      for (const mode of ['text','visuals','music']) {
        await get('.choice[data-part='+mode+']').click()
        await visible('[data-mode='+mode+']')
        await fit()
        if (mode === 'text') {
          await get('.swatches .yellow').click()
          await get('#sizing').press('End')
          await page.waitForFunction(() => {
            const word = document.querySelector('.lab .lines .lit')
            return word && getComputedStyle(word).color === 'rgb(255, 217, 85)'
          })
        }
        if (mode === 'visuals') {
          await visible('.lab.show-layer .clip-overlay')
          await get('#layer').click()
          assert.equal(await get('#layer').getAttribute('aria-pressed'),'false')
        }
        if (mode === 'music') {
          await playing('#example')
          for (const song of ['paper-planes','night-drive','afterglow']) {
            await get('[data-song='+song+']').click()
            assert.equal(await get('[data-song='+song+']').getAttribute('aria-pressed'),'true')
          }
          await get('#mix').press('End')
          await get('.sample-play').click()
          await paused('#example')
        }
      }
      await scroll('.edit-note')
      if (!mobile) await visible('#compare[data-version="2"]')
      for (const version of ['1','2']) {
        await get('.versions button[data-version="'+version+'"]').click()
        assert.equal(await get('#compare').getAttribute('data-version'),version)
        assert.equal(await get('#compare>img[aria-hidden=false]').count(),1)
      }
      for (const summary of await get('summary').all()) {
        await summary.click()
        await page.waitForFunction(() => document.querySelectorAll('details[open]').length === 1)
      }
      assert.equal(await get('details[open]').count(),1)
    }
    await scroll('#download')
    await fit()
    assert.deepEqual(errors,[])
    console.log('Download page passed at '+width+'×'+height+' with '+requests.size+' first-party resources')
    await page.close()
  }
})
