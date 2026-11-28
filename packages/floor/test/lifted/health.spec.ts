// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/health.spec.ts
// Changed: runs on the floor's composition (`testFloor`); the failing reply goes to a probe Source kind instead of the chat CLI; the relay and notice cases dropped with the brain's inbox.
/** Runtime health reporting: per-component error states and recovery on subsequent success. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { OutboundMessage } from '@factory-floor/core'
import type { SourceKind } from '../../src/sources/kind.ts'
import { testFloor } from '../composition-fixture.ts'

let h: Awaited<ReturnType<typeof testFloor>>
/** The probe Source kind's channel; a test makes it fail. */
let send: ReturnType<typeof vi.fn<(message: OutboundMessage) => Promise<'sent'>>>
beforeEach(async () => {
  h = await testFloor()
  send = vi.fn(async () => 'sent' as const)
  const probe: SourceKind<Record<string, never>> = { kind: 'probe', title: { zh: '探针', en: 'Probe' }, description: { zh: '', en: '' }, health: [],
    schema: z.object({}).strict(), fields: [],
    channel: { send: async (_host, message) => send(message), link: () => ({ url: '', label: { zh: '探针', en: 'Probe' } }) } }
  h.floor.sources.register(probe)
})
afterEach(async () => { await h.remove() })

/** Advance fake `Date.now()` by `ms` and pump due runtime work. */
async function at(ms: number) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms })
  try { await h.floor.pump(); await h.floor.idle() } finally { vi.useRealTimers() }
}
const reply = (id: string) => { h.floor.outbox.send({ id, channel: { source: 'probe', thread: 'probe:9', address: {} }, text: 'Merged.', kind: 'notice' }) }

it('reports a reply in error once it failed three times, clears it once the reply was sent, and leaves the runtime ready', async () => {
  send.mockRejectedValue(new Error('internal error (2200)'))
  reply('stuck')
  // The reply fails three times in a row: after 0, 5 and 15 seconds.
  await h.floor.idle(); await at(5000); await at(15_000)
  expect(h.floor.health).toMatchObject({ reply: { state: 'error', detail: expect.stringContaining('2200') }, runtime: { state: 'ready' } })
  send.mockResolvedValue('sent')
  await at(35_000)
  expect(h.floor.health).toMatchObject({ reply: { state: 'ready' }, runtime: { state: 'ready' } })
})

it('has no relay and no notice entry: the floor has no brain to tell', async () => {
  expect(Object.keys(h.floor.health)).not.toContain('relay')
  expect(Object.keys(h.floor.health)).not.toContain('notice')
})
