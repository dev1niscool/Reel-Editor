import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tempHome } from './helpers'
import { allowedReleaseUrl, createUpdateService, isNewer, LATEST_URL } from '../src/main/update-check'

const expected = 'https://github.com/dev1niscool/Reel-Editor/releases/tag/v0.3.0'
function fixture(body: object = { tag_name:'v0.3.0', html_url:'https://example.org/redirect' }) {
  let now = 2_000_000_000_000
  const request = vi.fn(async () => Response.json(body))
  const openExternal = vi.fn(async () => {})
  const send = vi.fn()
  const options = { path: join(tempHome(), 'updates.json'), request, now: () => now, version:'0.2.0', openExternal, send }
  return { service:createUpdateService(options), request, openExternal, send, options, advance: (ms:number) => now+=ms }
}

it('checks the exact public Releases API only when requested, with no provider settings or identifiers', async () => {
  const {service,request} = fixture()
  expect(LATEST_URL).toBe('https://api.github.com/repos/dev1niscool/Reel-Editor/releases/latest')
  expect(await service.status()).toEqual({enabled:false, checkedAt:null, notice:null, error:null})
  await service.refreshIfDue()
  expect(request).not.toHaveBeenCalled()
  expect(await service.check()).toMatchObject({enabled:false,notice:{version:'0.3.0',url:expected}})
  expect(request).toHaveBeenCalledWith(LATEST_URL, expect.objectContaining({
    credentials:'omit', redirect:'error', headers:{'User-Agent':'ReelEditor',Accept:'application/vnd.github+json'}
  }))
})
it('persists only explicit opt-in, throttles background checks including failures, and can opt out', async () => {
  const {service,options,request,advance} = fixture()
  await service.setEnabled(true)
  const next = createUpdateService(options)
  await next.refreshIfDue()
  expect(request).toHaveBeenCalledTimes(1)
  advance(86400001)
  request.mockRejectedValueOnce(new Error('offline'))
  await Promise.all([next.refreshIfDue(),next.refreshIfDue()])
  await next.refreshIfDue()
  expect(request).toHaveBeenCalledTimes(2)
  expect((await next.status()).error).toBeTruthy()
  await next.setEnabled(false)
  advance(86400001)
  await next.refreshIfDue()
  expect(request).toHaveBeenCalledTimes(2)
  expect((await next.status()).notice).toBeNull()
})
it('only opens a locally constructed, exact release page and dismisses a specific version', async () => {
  const {service,openExternal} = fixture()
  expect(allowedReleaseUrl(expected)).toBe(expected)
  for (const url of ['https://github.com/dev1niscool/Reel-Editor/pulls', expected+'?q=a', expected.replace('github.com','github.com.invalid'), expected.replace('https:','http:'),expected+'#foo']) {
    expect(allowedReleaseUrl(url)).toBeNull()
    await expect(service.open(url)).rejects.toBeDefined()
  }
  await service.setEnabled(true)
  await service.open(expected)
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(expected)
  await service.dismiss('0.3.0')
  expect((await service.status()).notice).toBeNull()
})
it('does numeric comparisons and excludes pre-releases, drafts and malformed tags', async () => {
  expect(isNewer('1.10.0','1.9.9')).toBe(true)
  expect(isNewer('1.0.0','1.0.0-beta')).toBe(true)
  for(const body of [{tag_name:'v0.2.0'}, {tag_name:'v0.4.0',draft:true},{tag_name:'v1.0.0',prerelease:true},{tag_name:'v2.0.0-beta'},{tag_name:'v3.0.0/../../x'}]) {
    expect((await fixture(body).service.check()).notice).toBeNull()
  }
})
