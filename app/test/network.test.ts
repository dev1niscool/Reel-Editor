import { expect, it } from 'vitest'
import { canLoad, canOpen } from '../src/main/network'

it('only allows local resources including media in the editor', () => {
  for (const url of ['reel-media://local/clip.mp4', 'file:///app/assets/main.js', 'blob:null/77', 'data:image/webp;base64,ab'])
    expect(canLoad(url)).toBe(true)
  for (const url of ['https://api.github.com', 'http://localhost:8765', 'file://server/share', 'file:////server/share','ftp://external', 'wss://example.com', 'about:blank', 'invalid'])
    expect(canLoad(url)).toBe(false)
})
it('only grants the exact Vite server and HMR socket in development', () => {
  const server = 'http://127.0.0.1:5173/'
  expect(canLoad(server + '@vite/client', server)).toBe(true)
  expect(canLoad('ws://127.0.0.1:5173',server)).toBe(true)
  expect(canLoad('ws://127.0.0.1:5174',server)).toBe(false)
  expect(canLoad('http://127.0.0.1:5173@evil.org',server)).toBe(false)
})
it('only user-facing destinations are accepted for external links', () => {
  expect(canOpen('https://www.instagram.com/')).toBe(true)
  expect(canOpen('https://www.instagram.com/@someone')).toBe(false)
  expect(canOpen('https://www.instagram.com/?text=secret')).toBe(false)
  expect(canOpen('file:///tmp/my.mov')).toBe(false)
  expect(canOpen('javascript:alert()')).toBe(false)
})

it('limits file navigation to packaged renderer resources', () => {
  const dir = process.platform === 'win32' ? 'C:/apps/Reel Editor/out/renderer' : '/apps/Reel Editor/out/renderer'
  const base = process.platform === 'win32' ? 'file:///C:/apps/Reel%20Editor/out/renderer/' : 'file:///apps/Reel%20Editor/out/renderer/'
  expect(canLoad(base+'index.html',undefined,dir)).toBe(true)
  expect(canLoad(base+'assets/app.js',undefined,dir)).toBe(true)
  expect(canLoad(base+'../secrets.txt',undefined,dir)).toBe(false)
  expect(canLoad(base+'..%2fsecrets.txt',undefined,dir)).toBe(false)
  expect(canLoad(base+'../renderer-other/index.html',undefined,dir)).toBe(false)
})
