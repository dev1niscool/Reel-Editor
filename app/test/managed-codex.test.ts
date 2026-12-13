import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { tempHome } from './helpers'
import * as managed from '../src/main/managed-codex'

const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const data = Buffer.from('local test binary, never executed')
const zipped = zstdCompressSync(data)
const artifact = {
  file:'codex-x86_64-unknown-linux-musl.zst',
  size:zipped.byteLength, sha256:hash(zipped),
  binarySize:data.byteLength, binarySha256:hash(data)
}
const fixture = (payload=zipped, file=artifact) => {
  const root=tempHome()
  const request=vi.fn(async()=>new Response(Uint8Array.from(payload)))
  const progress=vi.fn()
  return { managed: managed.createManagedCodex({root,request,progress,artifact:file}), request, progress, root }
}
it('covers supported platforms with pinned release artifacts only',()=>{
  for(const platform of ['linux','win32','darwin'] as const)for(const arch of ['arm64','x64']){
    const spec=managed.artifactFor(platform,arch)
    expect(spec?.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(spec?.binarySha256).toMatch(/^[a-f0-9]{64}$/)
    expect(spec?.file).toMatch(/^codex-[a-z0-9_.-]+\.zst$/)
  }
  expect(managed.artifactFor('linux','ia32')).toBeNull()
})
it('does no work until requested, verifies both digests and rechecks local changes',async()=>{
  const f=fixture()
  expect(f.managed.bin()).toBeNull()
  const info=f.managed.info()!
  expect(info.home).toBe(join(f.root,'ai','codex'))
  expect(info.source).toMatch(/^https:\/\/github\.com\/openai\/codex\/releases\/download\/rust-v/)
  expect(f.request).not.toHaveBeenCalled()
  const result=await f.managed.install()
  expect(result.installed).toBe(true)
  expect(f.managed.bin()).toBe(info.destination)
  expect(await fs.readFile(info.destination)).toEqual(data)
  expect(f.progress.mock.calls.map(([p])=>p.stage)).toContain('verifying')
  await fs.writeFile(info.destination,Buffer.alloc(data.length,0))
  expect(f.managed.bin()).toBeNull()
})
it('never replaces a file or retains an executable on any digest mismatch',async()=>{
  for(const f of [fixture(Buffer.from('short')), fixture(zipped,{...artifact,sha256:'1'.repeat(64)}),fixture(zipped,{...artifact,binarySha256:'1'.repeat(64)})]){
    const target=f.managed.info()!.destination
    await fs.mkdir(dirname(target),{recursive:true})
    await fs.writeFile(target,'older binary')
    await expect(f.managed.install()).rejects.toBeDefined()
    expect(await fs.readFile(target,'utf8')).toBe('older binary')
    expect(await fs.readdir(dirname(target))).toHaveLength(1)
  }
})
it('rejects cross-site redirects and stops on cancellation',async()=>{
  const f=fixture()
  f.request.mockResolvedValueOnce(Response.redirect('https://example.org/codex.zst', 302))
  await expect(f.managed.install()).rejects.toBeDefined()
  expect(f.request).toHaveBeenCalledTimes(1)
  const p=f.managed.install()
  f.managed.cancel()
  await expect(p).rejects.toBeDefined()
  expect(f.managed.bin()).toBeNull()
})
