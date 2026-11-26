// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/followups.spec.ts
// Changed: over the composition (`testFloor`) with the chat test kind; the brain is the test's relay, notice and candidate handlers and its tools by caller; a worker's deliveries are its Ticket's Inputs; the model-turn case dropped (listed at the end).
/** Follow-up routing: human messages on subscribed threads go directly to the ticket worker and notify the brain without starting an Eval. */
import { afterEach, expect, it, vi } from 'vitest'
import type { Ticket, Trigger } from '@factory-floor/core'
import type { CandidateCard } from '../../src/app/assessor.ts'
import { repliedTo } from '../../src/app/links.ts'
import { inputMessage, triggerMessage } from '../../src/executor/brief.ts'
import type { CallerIdentity } from '../../src/runtime-types.ts'
import { testFloor } from '../composition-fixture.ts'
import { BRAIN, workerOf } from '../tools-host.ts'
import { chatKind, chatTrigger } from './chat-kind.ts'

const CHAT = 'c_team'
const ALICE = 'u_alice'
const THREAD = `chat:${CHAT}:m_1`
/** Alice may originate work; the team chat is received in full; candidates become work in auto mode. */
const SETTINGS = { eval: { mode: 'auto' }, policy: { sources: { chat: { allowed: [{ id: ALICE, name: 'Alice' }] } } },
  sources: { chat: { enabled: true, config: { chats: [{ chatId: CHAT, listen: 'all' }], directMessages: true } } } }
/** The digits of `id` as seconds after a fixed time, so messages keep their order. */
const at = (id: string) => new Date(Date.parse('2026-09-09T00:00:00Z') + Number(id.replace(/\D/g, '') || 0) * 1000).toISOString()
type Extra = Partial<Parameters<typeof chatTrigger>[0]>
/** Alice's message in the team chat that mentions the agent, on its own Thread unless `rootId` names one. */
const request = (id: string, text: string, extra: Extra = {}): Trigger =>
  chatTrigger({ messageId: `m_${id}`, chatId: CHAT, sender: ALICE, text, mentioned: true, at: at(id), ...extra })
/** Alice's message on the Thread of `m_1` that mentions nobody. */
const followup = (id: string, text: string, extra: Extra = {}): Trigger => request(id, text, { mentioned: false, rootId: 'm_1', ...extra })
const signal = new AbortController().signal

type Floor = Awaited<ReturnType<typeof testFloor>>
let floor: Floor | undefined
afterEach(async () => { vi.useRealTimers(); await floor?.remove(); floor = undefined })

/**
 * A floor on a fresh Store with the chat kind registered and the test as its brain: the relays and notices the brain would
 * read, and the candidate cards it would take, are recorded until `clear`. `failRelays` makes that many relay deliveries fail.
 */
async function start() {
  floor = await testFloor({ settings: SETTINGS })
  const f = floor.floor, store = floor.store
  f.sources.register(chatKind)
  const relays: Record<string, unknown>[] = [], notices: Record<string, unknown>[] = [], cards: CandidateCard[] = []
  const state = { failRelays: 0 }
  f.effects.handle('relay', async ({ text }) => {
    if (state.failRelays > 0) { state.failRelays--; throw new Error('brain gone') }
    relays.push(JSON.parse(text) as Record<string, unknown>)
  })
  f.effects.handle('notice', async ({ value }) => { notices.push(value) })
  f.assessor.useDeliver(async (_candidate, card) => { cards.push(card) })
  /** Each Ticket's Inputs that are older than the last `clear`. */
  const seen = new Map<string, number>()
  const fresh = (ticketId: string) => (store.tickets.get(ticketId)?.inputs ?? []).slice(seen.get(ticketId) ?? 0)

  async function call(caller: CallerIdentity, name: string, args: unknown): Promise<Record<string, unknown>> {
    const answer = await f.tools.call(caller, name, args, signal)
    const text = answer.content[0]!.text
    if (answer.isError) throw new Error(text)
    return JSON.parse(text) as Record<string, unknown>
  }
  /** The worker of `ticketId`'s current Assignment. */
  const worker = (ticketId: string) => workerOf(store.tickets.get(ticketId)!)
  return {
    f, store, state, notices, cards,
    /** The relays the brain read since the last `clear`, of `kind` when given. */
    relays: (kind?: string) => relays.filter(item => kind === undefined || item.kind === kind),
    /** The brain's follow-up notices since the last `clear`. */
    followups: () => relays.filter(item => item.kind === 'follow_up'),
    /** The trigger ids of the candidates the brain took since the last `clear`. */
    candidates: () => cards.map(card => card.trigger_id),
    /** The messages a Ticket's worker reads since the last `clear`, as its executor types them. */
    deliveries: (ticketId: string) => fresh(ticketId).flatMap(input => {
      const trigger = input.kind === 'trigger' ? store.triggers.get(input.triggerId) : undefined
      const text = inputMessage(input, trigger ? triggerMessage(trigger, {}) : undefined)
      return text === undefined ? [] : [text]
    }),
    /** The messages of other people a Ticket's worker reads since the last `clear`. */
    received: (ticketId: string) => fresh(ticketId).flatMap(input => {
      if (input.kind !== 'trigger') return []
      const trigger = store.triggers.get(input.triggerId)
      return [JSON.parse(inputMessage(input, trigger ? triggerMessage(trigger, {}) : undefined)!) as Record<string, unknown>]
    }),
    clear() {
      relays.length = 0; notices.length = 0; cards.length = 0
      for (const ticket of store.tickets.list()) seen.set(ticket.id, ticket.inputs.length)
    },
    worker,
    call,
    brain: (name: string, args: Record<string, unknown>) => call(BRAIN, name, args),
    /** Routes one decision with the brain's orchestrator_route; a refused one throws its reason. */
    async route(item: Record<string, unknown>): Promise<Record<string, unknown>> {
      const { results } = await call(BRAIN, 'orchestrator_route', { decisions: [item] }) as { results: Record<string, unknown>[] }
      if (results[0]!.refused) throw new Error(String(results[0]!.refused))
      return results[0]!
    },
    /** Receives `trigger`, has the brain accept it, and lets the stand-in executor start its worker. */
    async accepted(trigger: Trigger): Promise<{ ticket: Ticket; worker: () => CallerIdentity }> {
      f.receive(trigger); await f.idle()
      const { results } = await call(BRAIN, 'orchestrator_route', { decisions: [{ kind: 'accept', trigger_id: trigger.id, title: `Fix ${trigger.id}`,
        worktree_name: 'fix-regression', acknowledgement: 'On it: fixing the regression.' }] }) as { results: Record<string, unknown>[] }
      if (results[0]!.refused) throw new Error(String(results[0]!.refused))
      await f.idle()
      const ticket = store.tickets.get((results[0]!.ticket as { ticket_id: string }).ticket_id)!
      return { ticket, worker: () => worker(ticket.id) }
    },
  }
}

it('delivers a follow-up to the worker and tells the brain with a card, without an Eval', async () => {
  const h = await start()
  const { ticket } = await h.accepted(request('1', 'fix the regression'))
  h.clear()
  const message = followup('2', 'and change the title while you are at it', { parentId: 'm_1' })
  h.f.receive(message)
  await h.f.idle()
  expect(h.received(ticket.id)).toEqual([expect.objectContaining({ trigger_id: message.id, text: 'and change the title while you are at it' })])
  expect(h.followups()).toEqual([{ kind: 'follow_up', trigger_id: message.id, from: ALICE, thread: THREAD, at: message.at,
    text: 'and change the title while you are at it',
    replies_to: { trigger_id: ticket.origin.triggerId, preview: 'fix the regression' },
    delivered_to: [{ ticket_id: ticket.id, title: ticket.title, state: 'working' }],
    note: expect.stringContaining('worker has it and decides') }])
  // No candidate, no Eval, no Decision: nothing waits on the brain, and the Thread's queue stays free.
  expect(h.candidates()).toEqual([])
  expect(h.store.threads.get(THREAD)).toMatchObject({ pending: [] })
  expect(h.store.threads.get(THREAD)).not.toHaveProperty('evaluating')
  expect(h.store.decisions.byThread(THREAD)).toHaveLength(1)
  expect(h.store.triggers.disposition(message.id)).toEqual({ fanout: [ticket.id], at: expect.any(String) })
})

it('sends a person\'s message that reaches no ticket, such as only one a person stopped, to Eval as before', async () => {
  const h = await start()
  const { ticket } = await h.accepted(request('1', 'fix the regression'))
  h.f.engine.stopTicket(ticket.id)
  h.clear()
  const message = followup('2', 'try another way', { mentioned: true })
  h.f.receive(message)
  await h.f.idle()
  expect(h.followups()).toEqual([])
  expect(h.candidates()).toEqual([message.id])
})

it('leaves a delivered follow-up to its ticket\'s worker: the brain may stop the ticket on it, and route it only once handed back',
  async () => {
  const h = await start()
  const { ticket, worker } = await h.accepted(request('1', 'fix the regression'))
  const other = await h.accepted(request('3', 'another thing'))
  const settle = async (id: string, text: string, sender?: string) => {
    const message = followup(id, text, sender ? { sender } : {})
    h.f.receive(message); await h.f.idle()
    return message.id
  }
  const decides = /its worker decides whether it belongs there/
  // A guest's follow-up stays inferred, so its stop does not stop the work; the brain cannot route or requeue it.
  const guest = await settle('4', 'stop doing that', 'u_guest')
  expect(await h.route({ kind: 'stop', ticket_id: ticket.id, trigger_id: guest })).toMatchObject({ decision: 'ignore' })
  await expect(h.route({ kind: 'accept', trigger_id: guest, title: 'More', worktree_name: 'more', acknowledgement: 'ok' }))
    .rejects.toThrow(decides)
  await expect(h.brain('orchestrator_trigger_requeue', { trigger_id: guest })).rejects.toThrow(decides)
  // A person may still send it to Eval, with the Engine command a person's requeue runs.
  expect(h.f.engine.reevaluate(guest)).toBe(true)
  await h.f.pump(); await h.f.idle()
  expect(h.candidates()).toContain(guest)
  // Alice's follow-ups carry her authority once the worker hands them back: one goes to the other ticket, one becomes new work.
  const attach = await settle('5', 'this one is actually about the other thing')
  await expect(h.route({ kind: 'attach', ticket_id: other.ticket.id, trigger_id: attach })).rejects.toThrow(decides)
  await h.call(worker(), 'orchestrator_trigger_handback', { trigger_id: attach, reason: 'It is about the other request.' })
  expect(await h.route({ kind: 'attach', ticket_id: other.ticket.id, trigger_id: attach }))
    .toMatchObject({ ticket: expect.objectContaining({ ticket_id: other.ticket.id }) })
  const work = await settle('6', 'also add an export button')
  const item = { trigger_id: work, title: 'Export button', worktree_name: 'export', acknowledgement: 'On it: adding the export button.' }
  await expect(h.route({ kind: 'accept', ...item })).rejects.toThrow(decides)
  // The attach subscribed the other ticket to this thread, so its worker decides the message too; it is new work once both
  // hand it back.
  await h.call(worker(), 'orchestrator_trigger_handback', { trigger_id: work, reason: 'It asks for an export button.' })
  await expect(h.route({ kind: 'accept', ...item })).rejects.toThrow(decides)
  await h.call(other.worker(), 'orchestrator_trigger_handback', { trigger_id: work, reason: 'Not this ticket either.' })
  const accepted = await h.route({ kind: 'accept', ...item })
  expect(h.store.tickets.get((accepted.ticket as { ticket_id: string }).ticket_id)!.mandate).toMatchObject({ strength: 'explicit' })
  // A stop on a person's request needs no hand-back.
  const stop = await settle('7', 'hold on, stop for now')
  expect(await h.route({ kind: 'stop', ticket_id: ticket.id, trigger_id: stop })).toMatchObject({ decision: 'stop' })
  expect(h.store.tickets.get(ticket.id)!.ended).toMatchObject({ by: 'human', outcome: 'stopped' })
})

it('keeps a follow-up\'s notice in the effect queue until the brain takes it, and sends it once', async () => {
  const h = await start()
  await h.accepted(request('1', 'fix the regression'))
  h.clear()
  h.state.failRelays = 1
  const message = followup('2', 'one more point')
  h.f.receive(message)
  await h.f.idle()
  // The notice is stored with the intake's transaction, keyed by its Trigger, and a duplicate message adds nothing.
  expect(h.store.db.prepare("SELECT key FROM effect WHERE kind = 'relay'").all()).toEqual([{ key: `followup:${message.id}` }])
  expect(h.f.receive(followup('2', 'one more point'))).toBe('duplicate')
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2000 })
  try { await h.f.pump(); await h.f.idle() } finally { vi.useRealTimers() }
  expect(h.followups().map(item => item.trigger_id)).toEqual([message.id])
  expect(h.f.effects.pending('relay')).toBe(false)
})

it('relays a message a worker handed back as a candidate with the worker\'s reason', async () => {
  const h = await start()
  const { ticket, worker } = await h.accepted(request('1', 'fix the regression'))
  const message = followup('2', 'also add an export button')
  h.f.receive(message)
  await h.f.idle()
  h.clear()
  expect(await h.call(worker(), 'orchestrator_trigger_handback', { trigger_id: message.id, reason: 'It asks for an export button.' }))
    .toEqual({ trigger_id: message.id, queued: true })
  await h.f.pump(); await h.f.idle()
  // The candidate tells the brain; no requeue notice comes before it.
  expect(h.notices.filter(notice => 'trigger_requeued' in notice)).toEqual([])
  expect(h.cards.find(card => card.trigger_id === message.id)).toMatchObject({ strength: 'explicit',
    handed_back: [{ trigger_id: message.id, ticket_id: ticket.id, reason: 'It asks for an export button.' }] })
  await expect(h.call(worker(), 'orchestrator_trigger_handback', { trigger_id: message.id,
    reason: 'Again' })).rejects.toThrow(/handed that trigger back/)
  // Attaching it back to the ticket that returned it is refused.
  await expect(h.route({ kind: 'attach', ticket_id: ticket.id, trigger_id: message.id }))
    .rejects.toThrow(/handed that trigger back as beyond it/)
})

it('lets a worker follow a related thread for context, which the brain hears of without waking, and notes a ticket', async () => {
  const h = await start()
  const { ticket, worker } = await h.accepted(request('1', 'fix the regression'))
  h.clear()
  expect(await h.call(worker(), 'orchestrator_thread_follow', { thread: 'tracker:7',
    reason: 'The issue it fixes.' })).toEqual({ followed: true, thread: 'tracker:7' })
  await h.f.idle()
  expect(h.store.threads.get('tracker:7')).toMatchObject({ subscriptions: [ticket.id], context: [ticket.id] })
  expect(h.notices).toEqual([expect.objectContaining({ thread_followed: { ticket_id: ticket.id, thread: 'tracker:7',
    reason: 'The issue it fixes.' } })])
  expect(h.relays()).toEqual([])
  await expect(h.call(worker(), 'orchestrator_thread_follow', { thread: 'tracker', reason: 'x' })).rejects.toThrow(/<source>:<id>/)
  expect(await h.brain('orchestrator_ticket_note', { ticket_id: ticket.id, text: 'Ticket B renamed the setting.' }))
    .toMatchObject({ reason: 'Noted for the worker' })
  await h.f.idle()
  expect(h.deliveries(ticket.id)).toEqual([expect.stringContaining('Note from the orchestrator, for context only: Ticket B renamed the setting.')])
})

it('takes the message a follow-up answers from its Source kind, whichever kind it is', async () => {
  const h = await start()
  const parent = request('1', 'the earlier message')
  h.store.triggers.save(parent)
  const reply = { ...request('2', 'a reply'), source: 'other' }
  expect(repliedTo({ store: h.store, sources: { repliesTo: trigger => trigger.id === reply.id ? parent.id : undefined } },
    reply)).toEqual(parent)
  expect(repliedTo({ store: h.store, sources: { repliesTo: () => undefined } }, reply)).toBeUndefined()
  expect(repliedTo(h.f, followup('3', 'yes', { parentId: 'm_1' }))).toEqual(parent)
})

it('tells the brain of a follow-up to an ended ticket once the ticket resumes, and not when it cannot', async () => {
  const h = await start()
  const { ticket, worker } = await h.accepted(request('1', 'fix the regression'))
  await h.call(worker(), 'orchestrator_report', { state: 'ready', summary: 'Done' })
  expect(h.store.tickets.get(ticket.id)!.ended).toBeDefined()
  // While processing is paused the message waits for the ticket, which has not resumed: the brain hears nothing yet.
  await h.f.settings.pause(true, 'panel')
  h.clear()
  const message = followup('2', 'change the title once more')
  h.f.receive(message); await h.f.idle()
  expect(h.followups()).toEqual([])
  await h.f.settings.pause(false, 'panel')
  await h.f.pump(); await h.f.idle()
  expect(h.store.tickets.get(ticket.id)!.ended).toBeUndefined()
  expect(h.followups()).toEqual([expect.objectContaining({ trigger_id: message.id, delivered_to: [expect.objectContaining({ ticket_id: ticket.id })] })])
})

it('tells the brain nothing of a message it attached to an ended ticket, which resumes for it', async () => {
  const h = await start()
  const { ticket, worker } = await h.accepted(request('1', 'fix the regression'))
  await h.call(worker(), 'orchestrator_report', { state: 'dropped', summary: 'nothing to do' })
  const message = request('40', 'that change from last time needs another tweak')
  h.f.receive(message); await h.f.idle()
  await h.route({ kind: 'attach', ticket_id: ticket.id, trigger_id: message.id })
  await h.f.idle()
  expect(h.store.tickets.get(ticket.id)!.ended).toBeUndefined()
  expect(h.followups()).toEqual([])
})

it('tells the brain of a follow-up an earlier version queued for Eval, when the queue lets it go', async () => {
  const h = await start()
  const { ticket } = await h.accepted(request('1', 'fix the regression'))
  const message = followup('2', 'have a look at the logs too')
  h.clear()
  // An earlier version delivered the follow-up to the ticket, queued it for Eval as well, and told the brain nothing.
  h.store.atomic(() => {
    h.store.triggers.save(message)
    h.store.triggers.saveDisposition(message.id, { fanout: [ticket.id], at: message.at })
    h.store.threads.save({ ...h.store.threads.get(THREAD)!, pending: [message.id] })
  })
  await h.f.pump(); await h.f.idle()
  expect(h.store.threads.get(THREAD)).toMatchObject({ pending: [] })
  expect(h.followups()).toEqual([expect.objectContaining({ trigger_id: message.id, delivered_to: [expect.objectContaining({ ticket_id: ticket.id })] })])
})

it('sends a request on a thread a worker follows only for context to Eval, and marks the worker\'s copy as context', async () => {
  const h = await start()
  const { ticket, worker } = await h.accepted(request('1', 'fix the regression'))
  await h.call(worker(), 'orchestrator_thread_follow', { thread: `chat:${CHAT}:m_9`, reason: 'The same page.' })
  h.clear()
  const message = request('10', 'change this button too', { rootId: 'm_9' })
  h.f.receive(message)
  await h.f.idle()
  // It is nobody's follow-up: the brain assesses it, and the worker reads it as context.
  expect(h.candidates()).toEqual([message.id])
  expect(h.followups()).toEqual([])
  expect(h.store.triggers.disposition(message.id)).toMatchObject({ fanout: [ticket.id], context: [ticket.id] })
  expect(h.received(ticket.id)).toEqual([expect.objectContaining({ trigger_id: message.id, context: true })])
})

it('shows a candidate\'s message as its workers would read it, with the message it answers', async () => {
  const h = await start()
  const { ticket, worker } = await h.accepted(request('1', 'fix the regression'))
  const long = `Also, ${'the export button copy needs changing too. '.repeat(30)}`
  const reply = followup('2', long, { parentId: 'm_1' })
  h.f.receive(reply); await h.f.idle()
  await h.call(worker(), 'orchestrator_trigger_handback', { trigger_id: reply.id, reason: 'Another change.' })
  await h.f.pump(); await h.f.idle()
  const card = h.cards.find(item => item.trigger_id === reply.id)!
  expect(card).toMatchObject({ from: ALICE, text: long.slice(0, 600) + '…', chars: long.length, read: `trigger/${reply.id}`,
    replies_to: { trigger_id: ticket.origin.triggerId, preview: 'fix the regression' } })
  expect(card).not.toHaveProperty('triggers')
})

it('keeps a listed member\'s request on a ticket\'s thread to that ticket, so it is not done twice', async () => {
  const h = await start()
  const { ticket, worker } = await h.accepted(request('1', 'fix the copy of the settings page save button'))
  h.clear()
  // The benchmark's case: an addressed request from a listed member on the ticket's own thread.
  const message = followup('2', '[W1-a] change the overview page save button the same way', { mentioned: true })
  h.f.receive(message); await h.f.idle()
  // The worker has it and decides; the brain hears of it and cannot open a second ticket for it.
  expect(h.received(ticket.id)).toEqual([expect.objectContaining({ trigger_id: message.id })])
  expect(h.followups()).toEqual([expect.objectContaining({ trigger_id: message.id,
    note: expect.stringContaining('orchestrator_route kind stop') })])
  await expect(h.route({ kind: 'accept', trigger_id: message.id, title: 'Overview button',
    worktree_name: 'overview-button', acknowledgement: 'On it.' })).rejects.toThrow(/its worker decides whether it belongs there/)
  // The worker takes it as within its ticket and says so.
  expect(await h.call(worker(), 'orchestrator_ack', { trigger_id: message.id, text: 'On it: the overview save button too.' }))
    .toMatchObject({ trigger_id: message.id })
  expect(h.store.tickets.list().map(item => item.id)).toEqual([ticket.id])
  expect(h.candidates()).toEqual([])
})

it('leaves a follow-up to its ticket\'s worker after the brain drops the subscriptions of its thread', async () => {
  const h = await start()
  const { ticket } = await h.accepted(request('1', 'fix the regression'))
  const message = followup('2', 'also add an export button', { mentioned: true })
  h.f.receive(message); await h.f.idle()
  expect(await h.brain('orchestrator_thread_unsubscribe', { thread: THREAD })).toEqual({ removed: true, thread: THREAD })
  // The worker has the message and still decides it, so the brain cannot open a second ticket for it.
  await expect(h.route({ kind: 'accept', trigger_id: message.id, title: 'Export button', worktree_name: 'export',
    acknowledgement: 'On it: adding the export button.' })).rejects.toThrow(/its worker decides whether it belongs there/)
  expect(h.store.tickets.list().map(item => item.id)).toEqual([ticket.id])
})

it('tells a worker it may hand back a message beyond its ticket or for another one, also when the message resumed it', async () => {
  expect(inputMessage({ id: 'r', kind: 'resumed', triggerId: 't', at: '' })).toContain('hand it back with orchestrator_trigger_handback')
  const h = await start()
  const { worker } = await h.accepted(request('1', 'fix the regression'))
  expect(h.f.tools.list(worker()).tools.find(item => item.name === 'orchestrator_trigger_handback')!.description)
    .toContain('beyond this ticket or for another one')
})

// Dropped: 'costs the main Session one model call for a burst of follow-ups while it works, and two while it idles': it counts a DSH Session's model turns under steering; the brain is a worker in an hc terminal, and how relays reach it is the brain plugin's (F18).
