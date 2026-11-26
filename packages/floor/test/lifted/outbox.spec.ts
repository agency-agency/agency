// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/outbox.spec.ts
// Changed: runs on the floor's composition (`testFloor`), and the held message goes to a probe Source kind instead of the chat CLI; imports re-pointed.
/** Outbox delivery when processing is paused or a Source kind registers late. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { OutboundMessage } from '@factory-floor/core'
import type { SourceKind } from '../../src/sources/kind.ts'
import { testFloor } from '../composition-fixture.ts'

let h: Awaited<ReturnType<typeof testFloor>>
beforeEach(async () => { h = await testFloor() })
afterEach(async () => { await h.remove() })
async function at(ms: number) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms })
  try { await h.floor.pump(); await h.floor.sendReplies() } finally { vi.useRealTimers() }
}
/** A Source kind whose channel records each message it sends. */
function probe(sent: OutboundMessage[]): SourceKind<Record<string, never>> {
  return { kind: 'probe', title: { zh: '探针', en: 'Probe' }, description: { zh: '', en: '' }, health: [],
    schema: z.object({}).strict(), fields: [],
    channel: { send: async (_host, message) => { sent.push(message); return 'sent' }, link: () => ({ url: '', label: { zh: '探针', en: 'Probe' } }) } }
}
const channel = { source: 'probe', thread: 'probe:1', address: {} }

it('holds every message while processing is paused, and sends it once processing resumes', async () => {
  const sent: OutboundMessage[] = []
  h.floor.sources.register(probe(sent))
  await h.floor.settings.pause(true, 'panel')
  h.floor.outbox.send({ id: 'held', channel, text: 'Merged.', kind: 'notice' })
  await h.floor.sendReplies()
  expect([h.floor.outbox.status('held'), sent.length]).toEqual(['pending', 0])
  await h.floor.settings.pause(false, 'panel')
  await h.floor.pump(); await h.floor.sendReplies()
  expect(h.floor.outbox.status('held')).toBe('sent')
  expect(JSON.stringify(sent)).toContain('Merged.')
})

it('keeps a message for a Source that is not installed waiting, and sends it once the Source\'s kind registers', async () => {
  const sent: OutboundMessage[] = []
  h.floor.outbox.send({ id: 'waiting', channel, text: 'Done', kind: 'reply' })
  await h.floor.sendReplies()
  expect([h.floor.outbox.status('waiting'), h.floor.health.reply?.state]).toEqual(['pending', 'ready'])
  h.floor.sources.register(probe(sent))
  // A message whose Source was not installed is tried again after 5 seconds.
  await at(5000)
  expect([h.floor.outbox.status('waiting'), sent.map(message => message.id)]).toEqual(['sent', ['waiting']])
})
