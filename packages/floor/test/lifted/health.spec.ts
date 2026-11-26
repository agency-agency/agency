// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/health.spec.ts
// Changed: runs on the floor's composition (`testFloor`); a stand-in brain takes the `relay` and `notice` effects (the brain plugin's handlers are not part of the composition), and the failing reply goes to a probe Source kind instead of the chat CLI.
/** Runtime health reporting: per-component error states and recovery on subsequent success. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { OutboundMessage } from '@factory-floor/core'
import type { SourceKind } from '../../src/sources/kind.ts'
import { testFloor } from '../composition-fixture.ts'

let h: Awaited<ReturnType<typeof testFloor>>
/** The brain as the floor reaches it: `relay` wakes it with a message, `notice` gives it a notice to read at its next turn. */
let brain: { relay: ReturnType<typeof vi.fn<(text: string) => void>>; notice: ReturnType<typeof vi.fn<(summary: string) => void>> }
/** The probe Source kind's channel; a test makes it fail. */
let send: ReturnType<typeof vi.fn<(message: OutboundMessage) => Promise<'sent'>>>
beforeEach(async () => {
  h = await testFloor()
  brain = { relay: vi.fn(), notice: vi.fn() }
  h.floor.effects.handle('relay', async ({ text }) => { brain.relay(text) })
  h.floor.effects.handle('notice', async ({ summary }) => { brain.notice(summary) })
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
/** Retry a failed effect until it failed three times, after which its kind reports an error. */
async function failThrice() { await at(2000); await at(6000) }

it('reports a relay in error once it failed three times, clears it once the relay reached the brain, and leaves the runtime ready', async () => {
  for (let count = 0; count < 3; count++) brain.relay.mockImplementationOnce(() => { throw new Error('brain busy') })
  h.floor.brain.relay('r1', JSON.stringify({ kind: 'note' }))
  await h.floor.idle()
  expect(h.floor.health.relay).toMatchObject({ state: 'ready', detail: expect.stringContaining('1 waiting') })
  await failThrice()
  expect(h.floor.health.relay).toMatchObject({ state: 'error', detail: expect.stringContaining('brain busy') })
  await at(14_000)
  expect(h.floor.health).toMatchObject({ relay: { state: 'ready', detail: 'Nothing waiting' }, runtime: { state: 'ready' } })
})

it('keeps a failing relay\'s error while replies recover, and a failing reply\'s error while relays recover', async () => {
  const reply = (id: string) => { h.floor.outbox.send({ id, channel: { source: 'probe', thread: 'probe:9', address: {} }, text: 'Merged.', kind: 'notice' }) }
  brain.relay.mockImplementation(() => { throw new Error('brain gone') })
  h.floor.brain.relay('r2', JSON.stringify({ kind: 'note' }))
  send.mockRejectedValue(new Error('internal error (2200)'))
  reply('stuck')
  // Each fails three times in a row: the relay after 0, 2 and 6 seconds, the reply after 0, 5 and 15.
  await h.floor.idle(); await at(5000); await at(15_000)
  expect(h.floor.health).toMatchObject({ relay: { state: 'error' }, reply: { state: 'error', detail: expect.stringContaining('2200') } })
  send.mockResolvedValue('sent')
  await at(35_000)
  expect(h.floor.health).toMatchObject({ relay: { state: 'error' }, reply: { state: 'ready' } })
  send.mockRejectedValue(new Error('internal error (2200)'))
  reply('stuck-2')
  brain.relay.mockImplementation(() => {})
  await h.floor.idle(); await at(50_000); await at(70_000)
  expect(h.floor.health).toMatchObject({ relay: { state: 'ready' }, reply: { state: 'error' }, runtime: { state: 'ready' } })
})

it('reports a notice the brain did not receive three times, until one reaches it, and gives it each notice once', async () => {
  for (let count = 0; count < 3; count++) brain.notice.mockImplementationOnce(() => { throw new Error('brain busy') })
  await h.floor.settings.pause(true, 'panel')
  await failThrice()
  expect(h.floor.health.notice).toMatchObject({ state: 'error', detail: expect.stringContaining('brain busy') })
  brain.notice.mockClear()
  await h.floor.settings.pause(false, 'panel')
  expect(h.floor.health).toMatchObject({ notice: { state: 'ready' }, runtime: { state: 'ready' } })
  // The waiting pause notice was updated in place by the resume value and given to the brain once.
  expect(brain.notice).toHaveBeenCalledOnce()
})
