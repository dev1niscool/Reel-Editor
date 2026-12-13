import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { activeLine, nextPosition, formatTime, clipPosition } from '../site/reel.mjs'
const site = new URL('../site/',import.meta.url)
const read = file => readFile(new URL(file,site),'utf8')
const words = JSON.parse(await read('assets/demo-words.json')).words

test('project-relative resources and navigation work under the GitHub Pages subpath', async () => {
  const html = await read('index.html')
  assert.match(html, /<title>Reel Editor/)
  assert.match(html, /Content-Security-Policy/)
  assert.match(html, /connect-src 'self'/)
  for (const [,path] of html.matchAll(/(?:href|src|poster)="([^"]+)"/g)) {
    if (path.startsWith('#')) { assert.ok(html.includes('id="'+path.slice(1)+'"'), path); continue }
    if (path.startsWith('https://')) { assert.ok(['github.com','dev1niscool.github.io'].includes(new URL(path).hostname)); continue }
    assert.ok(!path.startsWith('/'),path)
    const url = new URL(path,site)
    assert.ok(url.href.startsWith(site.href))
    if (url.pathname.endsWith('/')) url.pathname+='index.html'
    assert.ok((await stat(url)).size>0,path)
  }
  assert.doesNotMatch(html, /(?:href|src)="(?:\.\/|\/)editor\//)
  assert.equal((html.match(/aria-label="Download Reel Editor for /g) ?? []).length,3)
  for (const suffix of ['.exe','.dmg','.tar.gz','SHA256SUMS.txt']) assert.ok(html.includes(suffix+'"'), suffix)
  assert.match(html, /id="download"/)
})
test('preview starts and ends cleanly and words never bleed across pauses', () => {
  assert.equal(activeLine(words, 0), null)
  assert.equal(activeLine(words, 0.1).text, 'We almost')
  assert.equal(activeLine(words, 0.45).active, 'almost')
  assert.equal(activeLine(words, 1.9), null)
  assert.equal(activeLine(words, 14.4), null)
  assert.equal(formatTime(14.4),'00:14')
  assert.equal(formatTime(0),'00:00')
  assert.equal(clipPosition(-1),0)
  assert.equal(clipPosition(22),14.4)
})
test('the interactive cut skips only chosen pauses and preserves spoken words', () => {
  assert.equal(nextPosition(1.8,words,false),1.8)
  assert.ok(nextPosition(1.8,words,true) > 1.8)
  for (const w of words) {
    const t = (w.s+w.e)/2
    assert.equal(nextPosition(t,words,true),t)
  }
})
test('promotional page has no third-party resources or analytics', async () => {
  for (const page of ['index.html']) {
    const html = await read(page)
    assert.doesNotMatch(html, /(?:src|poster)="(?:https?:)?\/\//i)
    assert.doesNotMatch(html, /google-analytics|gtag\(|cloudflareinsights|sentry\.io|plausible\.io|sendBeacon/)
  }
})
