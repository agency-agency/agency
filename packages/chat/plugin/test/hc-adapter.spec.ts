// hcAdapter: one call per call, passed through as given (method, params, options), errors unchanged; one subscription
// per subscribe, on the service's own stream, ended by the returned unsubscribe.
import { describe, expect, it } from 'vitest'
import type { HcService } from '@factory-floor/hc'
import { hcAdapter, type HcServiceSurface } from '../src/hc-adapter.ts'
import { FakeHcService, terminal } from './fixtures/fake-hc.ts'

const surface = (fake: FakeHcService): HcServiceSurface => fake as unknown as Pick<HcService, 'call' | 'subscribe'>

describe('hcAdapter', () => {
  it('passes a call through to ctx.hc.call with its method, params and options, and returns its answer', async () => {
    const fake = new FakeHcService()
    fake.answer = (method) => (method === 'terminal.get' ? { address: 't3' } : {})
    const hc = hcAdapter(surface(fake))
    await expect(hc.call('terminal.get', { terminal: 'w1' }, { timeoutMs: 1234 })).resolves.toEqual({ address: 't3' })
    expect(fake.calls).toEqual([{ method: 'terminal.get', params: { terminal: 'w1' }, options: { timeoutMs: 1234 } }])
  })

  it('leaves a failed call as hc-client made it: kind and uncertain survive', async () => {
    const fake = new FakeHcService()
    const refusal = Object.assign(new Error('blocked'), { kind: 'blocked', uncertain: false })
    fake.answer = () => { throw refusal }
    await expect(hcAdapter(surface(fake)).call('terminal.send', { terminal: 't1', text: 'x' })).rejects.toBe(refusal)
  })

  it('subscribes once per subscribe on the service stream, and the unsubscribe ends exactly that one', async () => {
    const fake = new FakeHcService([terminal('t1', 'w1')])
    const hc = hcAdapter(surface(fake))
    const seen: string[] = []
    const off = hc.subscribe({
      snapshot: (terminals, seq) => { seen.push(`snapshot ${terminals.map((t) => t.address).join(',')} @${seq}`) },
      event: (event) => { seen.push(`event ${event.type} ${event.terminal ?? ''}`) },
      lost: (why) => { seen.push(`lost ${why}`) },
    })
    await Promise.resolve()
    fake.emit({ type: 'status', terminal: 't1', seq: 1 })
    for (const handlers of fake.handlers) handlers.lost?.('silent')
    off()
    fake.emit({ type: 'turn', terminal: 't1', seq: 2 })
    expect(seen).toEqual(['snapshot t1 @0', 'event status t1', 'lost silent'])
    expect([fake.subscribes, fake.unsubscribes]).toEqual([1, 1])
  })
})
