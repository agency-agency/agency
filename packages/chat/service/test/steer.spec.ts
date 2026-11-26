// ChatService and the page's queue controls (plan P3 C14): a steer send into a working Claude walks accepted, then
// agent-queued from the transcript's queue-operation enqueue, then delivered from the queued prompt; a popAll puts it
// back to accepted; cancel takes back only what was never typed. FakeHc plus a temp Claude store, read by the real
// follower and reader-claude (the queued shapes of reader-claude's synthetic/queued.jsonl).
import { describe, expect, it } from 'vitest'

import type { ChatEvent, PendingSend } from '@factory-floor/chat-model/api'
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'

import { ChatService, type ChatServiceOptions } from '../src/service.ts'
import { FakeHc, SID, claudeHome, cleanup, sleep, term, turnLines, waitFor } from './helpers.ts'

const FAST = { pollMs: 15, watch: false, lingerMs: 60, relocateMs: 40 }

function setup(opts: Partial<ChatServiceOptions> = {}) {
  const hc = new FakeHc()
  const home = claudeHome()
  const reader = createClaudeReader({ home: home.root, procRoot: home.procRoot, env: {} })
  const service = new ChatService({ hc, readers: [reader as HarnessReader], follow: FAST, log: () => {}, ...opts })
  cleanup(() => service.close())
  const events: ChatEvent[] = []
  return { hc, home, service, events }
}

const line = (record: Record<string, unknown>) => JSON.stringify({ timestamp: new Date().toISOString(), sessionId: SID, ...record }) + '\n'
const enqueue = (content: string) => line({ type: 'queue-operation', operation: 'enqueue', content })
const absorbed = (content: string) => line({ type: 'queue-operation', operation: 'remove', content, reason: 'absorbed_mid_turn' })
const popAll = () => line({ type: 'queue-operation', operation: 'popAll' })
const queuedPrompt = (prompt: string, id: string) =>
  line({ type: 'attachment', uuid: id, attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt, delivery_id: `d-${id}` } })

/** The pending list's states for one clientId, in the order the page heard them. */
const path = (events: ChatEvent[], clientId: string) => {
  const states: string[] = []
  for (const e of events) {
    if (e.type !== 'pending') continue
    const p = e.pending.find((x: PendingSend) => x.clientId === clientId)
    if (p && states.at(-1) !== p.state) states.push(p.state)
  }
  return states
}

describe('steer from the page, through the transcript', () => {
  it('FXB: a steer while Claude draws a permission dialog (hc still says working) is refused `blocked`, nothing typed', async () => {
    const { hc, home, service, events } = setup()
    home.write(turnLines('Fix the failing test.', 'Running the tests.'))
    hc.answer = (method) => (method === 'terminal.read'
      ? { complete: true, how: 'screen', text: ' Bash command\n\n   rm -rf build\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No (esc)' }
      : {})
    hc.snapshot([term({ labels: home.labels(), status: { state: 'working', app: 'claude-code' } })])
    cleanup(service.follow('w1', (e) => events.push(e)))
    await service.snapshot('w1')
    await service.send('w1', { text: 'yes do it but also log it', clientId: 'c-race', mode: 'steer' })
    await waitFor(() => path(events, 'c-race').includes('refused') || undefined)
    expect(hc.of('terminal.read')).toHaveLength(1)
    expect(hc.of('terminal.send')).toHaveLength(0)
    expect(path(events, 'c-race')).not.toContain('accepted')
    expect((await service.snapshot('w1')).pending[0]).toMatchObject({ clientId: 'c-race', state: 'refused', reason: 'blocked' })
  })

  it('a steer send into a working Claude is accepted, then agent-queued by the enqueue, then delivered by its prompt', async () => {
    const { hc, home, service, events } = setup()
    home.write(turnLines('Fix the failing test.', 'Running the tests.'))
    hc.snapshot([term({ labels: home.labels(), status: { state: 'working', app: 'claude-code' } })])
    cleanup(service.follow('w1', (e) => events.push(e)))
    await service.snapshot('w1')
    const receipt = await service.send('w1', { text: 'also update the changelog', clientId: 'c-steer', mode: 'steer' })
    expect(receipt.state).toBe('sending')
    const sent = await waitFor(() => hc.of('terminal.send')[0])
    expect(sent.params).toEqual({ terminal: 't1', text: 'also update the changelog', caller: 'floor:chat', wait: false })
    await waitFor(() => path(events, 'c-steer').includes('accepted') || undefined)
    await sleep(20)
    home.append(enqueue('also update the changelog'))
    await waitFor(() => path(events, 'c-steer').includes('agent-queued') || undefined)
    expect((await service.snapshot('w1')).pending[0]).toMatchObject({ clientId: 'c-steer', state: 'agent-queued', mode: 'steer' })
    home.append(absorbed('also update the changelog') + queuedPrompt('also update the changelog', 'q1'))
    await waitFor(() => path(events, 'c-steer').includes('delivered') || undefined)
    expect(path(events, 'c-steer')).toEqual(['sending', 'accepted', 'agent-queued', 'delivered'])
    expect(hc.of('terminal.send')).toHaveLength(1)
  })

  it('a popAll puts the agent-queued send back to accepted; nothing is sent again', async () => {
    const { hc, home, service, events } = setup()
    home.write(turnLines('Earlier.', 'Yes.'))
    hc.snapshot([term({ labels: home.labels(), status: { state: 'working', app: 'claude-code' } })])
    cleanup(service.follow('w1', (e) => events.push(e)))
    await service.snapshot('w1')
    await service.send('w1', { text: 'and run lint', clientId: 'c-lint', mode: 'steer' })
    await waitFor(() => path(events, 'c-lint').includes('accepted') || undefined)
    await sleep(20)
    home.append(enqueue('and run lint'))
    await waitFor(() => path(events, 'c-lint').includes('agent-queued') || undefined)
    home.append(popAll())
    await waitFor(() => path(events, 'c-lint').at(-1) === 'accepted' || undefined)
    expect((await service.snapshot('w1')).pending[0]).toMatchObject({ state: 'accepted', reason: 'agent-queue-cleared' })
    expect(hc.of('terminal.send')).toHaveLength(1)
  })
})

describe('cancel', () => {
  it('takes back a held send (the worker is blocked); it is never typed', async () => {
    const { hc, service, events } = setup()
    hc.snapshot([term({ status: { state: 'blocked', kind: 'permission', app: 'claude-code' } })])
    cleanup(service.follow('w1', (e) => events.push(e)))
    expect(await service.send('w1', { text: 'next', clientId: 'c-held' })).toMatchObject({ state: 'held', reason: 'blocked' })
    expect(await service.cancel('w1', 'c-held')).toBe(true)
    expect((await service.snapshot('w1')).pending).toEqual([])
    expect(await service.cancel('w1', 'c-held')).toBe(false)
    hc.status('t1', 'idle')
    await sleep(20)
    expect(hc.of('terminal.send')).toHaveLength(0)
    // a replay of the cancelled id stays refused and sends nothing
    expect(await service.send('w1', { text: 'next', clientId: 'c-held' })).toMatchObject({ state: 'refused', reason: 'cancelled' })
    expect(hc.of('terminal.send')).toHaveLength(0)
  })

  it('refuses to cancel a send that was typed, an unknown id, and anything on a file worker; an unknown worker is 404', async () => {
    const { hc, service } = setup()
    hc.snapshot([term()])
    await service.send('w1', { text: 'hello', clientId: 'c-typed' })
    await sleep(10)
    expect(await service.cancel('w1', 'c-typed')).toBe(false)
    expect(await service.cancel('w1', 'c-never')).toBe(false)
    await expect(service.cancel('nobody', 'c-typed')).rejects.toMatchObject({ code: 'unknown_worker' })
    expect(hc.of('terminal.send')).toHaveLength(1)

    const files = new ChatService({ files: [{ worker: 'file', ref: { harness: 'claude', path: '/nonexistent.jsonl', sessionId: SID } }], log: () => {} })
    cleanup(() => files.close())
    expect(await files.cancel('file', 'c-1')).toBe(false)
  })
})
