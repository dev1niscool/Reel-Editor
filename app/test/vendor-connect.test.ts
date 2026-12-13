import { describe, expect, it, vi } from 'vitest'
import { createVendorConnect, type CliStatus } from '../src/main/vendor-connect'
import type { VendorInfo } from '../src/shared/api'

function fixture(initial: CliStatus['state']) {
  let state = initial
  const status = vi.fn(async (): Promise<CliStatus> => ({state, bin:'/private/codex',version:'0.177.4'}))
  const login = vi.fn(async (_bin:string, _signal:AbortSignal):Promise<{code:number|null,portBusy?:boolean,aborted?:boolean}> => {
    state='ready'
    return {code:0}
  })
  const select = vi.fn(async () => {})
  const emit = vi.fn((_info:VendorInfo) => {})
  const consent = vi.fn(async () => true)
  const vendor = createVendorConnect({status,login,select,emit,consent})
  return {status,login,select,emit,consent,vendor}
}

describe('Codex login',()=>{
  it('does not run anything until asked and never installs during connection', async()=>{
    const {status,vendor,login,select}=fixture('missing')
    expect(status).not.toHaveBeenCalled()
    expect((await vendor.connect()).problem).toBe('missing')
    expect(login).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })
  it('never returns the executable path or signs in after declining',async()=>{
    const {vendor,consent,login,select}=fixture('signed_out')
    expect(await vendor.status()).toEqual({vendor:'chatgpt',state:'signed_out',step:'idle',version:'0.177.4'})
    consent.mockResolvedValue(false)
    expect((await vendor.connect()).problem).toBe('cancelled')
    expect(login).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })
  it('checks the user session, confirms and selects exactly once',async()=>{
    const {vendor,consent,login,select,emit}=fixture('signed_out')
    const [a,b]=await Promise.all([vendor.connect(),vendor.connect()])
    expect(a).toEqual(b)
    expect(a.step).toBe('done')
    for(const fn of [consent,login,select])expect(fn).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls.map(([i])=>i.step)).toContain('checking')
  })
  it('never switches after cancellation while the browser is open',async()=>{
    const {vendor,login,select}=fixture('signed_out')
    login.mockImplementationOnce((_bin,signal)=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve({code:null,aborted:true}))))
    const pending=vendor.connect()
    await vi.waitFor(()=>expect(login).toHaveBeenCalled())
    vendor.cancel()
    expect((await pending).problem).toBe('cancelled')
    expect(select).not.toHaveBeenCalled()
  })
})
