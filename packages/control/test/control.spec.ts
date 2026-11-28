// The control methods on a real socket: identity by hello and launch token, the role gate of every method, a worker that
// reports only on its own Ticket, closure reasons, the views (needs-me lists a blocked worker), status with a held launch,
// the guarded send, and the event stream.
import { basename, dirname } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { KV } from '@factory-floor/store'
import { METHODS } from '../src/index.ts'
import { PARAMS } from '../src/commands.ts'
import { ControlError } from '@agency/rpc'
import { controlFloor, MASTER, type ControlFixture } from './floor.ts'

let fx: ControlFixture | undefined
afterEach(async () => {
  const errors = fx?.errors ?? []
  await fx?.close(); fx = undefined
  expect(errors).toEqual([])
})
const setup = async () => (fx = await controlFloor())

/** The control error a call fails with. */
async function failure(call: Promise<unknown>): Promise<ControlError> {
  const error = await call.then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(ControlError)
  return error as ControlError
}

describe('hello', () => {
  it('is the person without a terminal, and a worker of its own Ticket with its terminal and launch token', async () => {
    const f = await setup()
    const person = await f.connect()
    expect(await person.call('whoami')).toEqual({ role: 'person', floor: { id: MASTER, version: '0.1.0' } })
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const client = await f.connect()
    expect(await client.call('hello', { terminal: w.address, token: w.token })).toEqual({ role: 'worker', worker: w.name, ticket: ticket.id,
      assignment: w.assignment, recipe: 'fake', floor: { id: MASTER, version: '0.1.0' } })
    // The worker name serves as well as the terminal address (the MCP bridge falls back to AGENCY_WORKER).
    const byName = await f.connect()
    expect(await byName.call('hello', { terminal: w.name, token: w.token })).toMatchObject({ role: 'worker', ticket: ticket.id })
  })

  it('refuses an unknown terminal, a missing or wrong token, a binding on another core, and a standing helper', async () => {
    const f = await setup()
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    expect((await failure((await f.connect()).call('hello', { terminal: 't999', token: w.token }))).kind).toBe('forbidden')
    expect((await failure((await f.connect()).call('hello', { terminal: w.address }))).kind).toBe('forbidden')
    expect((await failure((await f.connect()).call('hello', { terminal: w.address, token: 'x'.repeat(43) }))).kind).toBe('forbidden')
    expect((await failure((await f.connect()).call('hello', { token: w.token }))).kind).toBe('invalid_params')
    const helper = await f.helper()
    expect((await failure((await f.connect()).call('hello', { terminal: helper.address, token: helper.token }))).message).toContain('standing helper')
    // A refused hello poisons the connection: it is not the person afterwards.
    const refused = await f.connect()
    await failure(refused.call('hello', { terminal: 't999', token: 'nope' }))
    expect((await failure(refused.call('status'))).kind).toBe('forbidden')
    // A binding on a core hc no longer follows names nothing.
    f.h.store.set(KV.hc.binding(w.assignment), { ...f.h.store.get(KV.hc.binding(w.assignment))!, core: 'old-core' })
    expect((await failure((await f.connect()).call('hello', { terminal: w.address, token: w.token }))).kind).toBe('forbidden')
  })

})

describe('the steering inbox', () => {
  it('lets a person leave a message that the worker reads and acknowledges, each as its own role', async () => {
    const f = await setup()
    const mine = await f.ticket('tidy the changelog', 'tidy-changelog')
    const other = await f.ticket('fix the README', 'fix-readme')
    const w = await f.worker(mine)
    const person = await f.connect()
    const worker = await f.connect({ terminal: w.address, token: w.token })
    expect(await person.call('inbox.leave', { id: mine.id, text: 'use the spare key', message: 'k1' })).toMatchObject({ ticket: mine.id, message: 'k1', state: 'queued', reused: false })
    expect(f.ring).toHaveBeenCalledWith(mine.id)
    expect(await person.call('inbox.leave', { id: mine.id, text: 'use the spare key', message: 'k1' })).toMatchObject({ reused: true })
    expect((await failure(person.call('inbox.leave', { id: mine.id, text: 'another', message: 'k1' }))).kind).toBe('conflict')
    expect((await failure(person.call('inbox.leave', { id: 'nope', text: 'x' }))).kind).toBe('not_found')
    expect(await person.call('inbox.ls', {})).toMatchObject([{ ticket: mine.id, id: 'k1', state: 'queued', from: 'person', text: 'use the spare key' }])
    expect(f.floor.needsMe()).toMatchObject([{ id: mine.id, why: ['mailWaiting'], mail: 1 }])
    // The worker acts on its own Ticket's inbox; the person has no tools of this kind; another Ticket's inbox stays empty.
    expect((await failure(person.call('inbox.read'))).kind).toBe('forbidden')
    expect((await failure(worker.call('inbox.ack', { ids: ['k1'] }))).kind).toBe('conflict')
    expect(await worker.call('inbox.read')).toMatchObject({ ticket: mine.id, messages: [{ id: 'k1', from: 'person', text: 'use the spare key' }] })
    expect(await person.call('inbox.ls', { id: mine.id })).toMatchObject([{ state: 'read' }])
    expect(await worker.call('inbox.ack', {})).toMatchObject({ ticket: mine.id, acknowledged: ['k1'] })
    expect(await person.call('inbox.ls', { id: mine.id })).toMatchObject([{ state: 'delivered' }])
    expect(f.floor.needsMe()).toEqual([])
    expect(await person.call('inbox.ls', { id: other.id })).toEqual([])
  })
})

describe('role gates', () => {
  it('lets a worker report only, and only on its own Ticket', async () => {
    const f = await setup()
    const mine = await f.ticket('tidy the changelog', 'tidy-changelog')
    const other = await f.ticket('fix the README', 'fix-readme')
    const w = await f.worker(mine)
    const worker = await f.connect({ terminal: w.address, token: w.token })
    for (const method of ['ticket.close', 'ticket.retry', 'say', 'ticket.note', 'pause', 'worker.send', 'ticket.handoff', 'inbox.leave', 'inbox.ls']) {
      expect((await failure(worker.call(method, { id: other.id }))).kind, method).toBe('forbidden')
    }
    // A Ticket id in the params is ignored: the report lands on the worker's own Ticket.
    expect(await worker.call('report', { state: 'ready', summary: 'Changelog tidied.', ticket: other.id }))
      .toMatchObject({ ticket: mine.id, state: 'ready', reported: true })
    expect(f.h.store.tickets.get(mine.id)!.ended?.outcome).toBe('completed')
    expect(f.h.store.tickets.get(other.id)!.ended).toBeUndefined()
    // The person does not report.
    expect((await failure((await f.connect()).call('report', { state: 'ready', summary: 'x' }))).kind).toBe('forbidden')
  })

  it('refuses a blocked report without human_action, and answers an unknown method not_found', async () => {
    const f = await setup()
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const worker = await f.connect({ terminal: w.address, token: w.token })
    expect((await failure(worker.call('report', { state: 'blocked', summary: 'stuck' }))).kind).toBe('invalid_params')
    expect((await failure(worker.call('no.such'))).kind).toBe('not_found')
  })

  it('passes a report\'s pull request to the floor, which refuses it unavailable while no Source reads pull requests', async () => {
    const f = await setup()
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const worker = await f.connect({ terminal: w.address, token: w.token })
    const refused = await failure(worker.call('report', { state: 'ready', summary: 'Opened PR 7.', pr_number: 7 }))
    expect([refused.kind, refused.message]).toEqual(['unavailable', 'No Source reads pull requests on this floor: report without pr_number'])
    // Nothing was recorded: the ready report did not end the Ticket as one without a pull request would.
    expect(f.h.store.tickets.get(ticket.id)!.ended).toBeUndefined()
    expect(f.h.store.tickets.get(ticket.id)!.assignments.at(-1)!.report).toBeUndefined()
  })

  it('serves every built-in method of the table except those other parts register', async () => {
    const f = await setup()
    const registered = new Set(f.control.methods().map(item => item.method))
    const missing = Object.keys(METHODS).filter(method => method !== 'hello' && !registered.has(method))
    expect(missing.sort()).toEqual(['down', 'up', 'worker.adopt', 'worker.discover', 'worker.handover'])
    for (const { method, roles } of f.control.methods()) expect(roles).toEqual(METHODS[method as keyof typeof METHODS].roles)
  })
})

describe('tickets', () => {
  it('closes only with a closure reason, recording <reason>:<target>', async () => {
    const f = await setup()
    const person = await f.connect()
    const ticket = await f.ticket()
    expect(await failure(person.call('ticket.close', { id: ticket.id }))).toMatchObject({ kind: 'invalid_params', data: { code: 'missing_reason' } })
    expect(await failure(person.call('ticket.close', { id: ticket.id, reason: 'bored' }))).toMatchObject({ data: { code: 'unknown_reason' } })
    expect(await failure(person.call('ticket.close', { id: ticket.id, reason: 'superseded' }))).toMatchObject({ data: { code: 'missing_target' } })
    const closed = await person.call<{ ended: { reason: string; outcome: string; by: string } }>('ticket.close',
      { id: ticket.id, reason: 'superseded', target: 'tk-next' })
    expect(closed.ended).toMatchObject({ outcome: 'stopped', by: 'human', reason: 'superseded:tk-next' })
    expect((await failure(person.call('ticket.close', { id: ticket.id, reason: 'canceled' }))).kind).toBe('conflict')
    expect((await failure(person.call('ticket.close', { id: 'nope', reason: 'canceled' }))).kind).toBe('not_found')
  })

  it('lists, shows, notes, retries under another recipe, and hands off', async () => {
    const f = await setup()
    const person = await f.connect()
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    expect(await person.call('ticket.ls', { open: true })).toEqual([expect.objectContaining({ id: ticket.id, title: 'tidy the changelog' })])
    const shown = await person.call<{ ticket: { id: string }; binding: Record<string, unknown>; bindings: Record<string, unknown>[]
      events: { type: string }[] }>('ticket.show', { id: ticket.id })
    expect(shown.ticket.id).toBe(ticket.id)
    expect(shown.binding).toMatchObject({ name: w.name, address: w.address })
    expect(shown.binding).not.toHaveProperty('tokenSha256')
    // Every Assignment's binding, oldest first, by its Assignment: here the one worker's.
    expect(shown.bindings).toEqual([expect.objectContaining({ assignment: w.assignment, name: w.name, address: w.address })])
    expect(shown.bindings[0]).not.toHaveProperty('tokenSha256')
    expect(await person.call('ticket.note', { id: ticket.id, text: 'The README moved.' })).toMatchObject({ ticket: ticket.id })
    // A running worker is not retryable; once it reports failed it is, and the recipe change reaches the executor first.
    expect((await failure(person.call('ticket.retry', { id: ticket.id }))).kind).toBe('conflict')
    f.h.engine.report(ticket.id, { state: 'failed', summary: 'tests red' })
    expect((await failure(person.call('ticket.retry', { id: ticket.id, recipe: 'nope' }))).kind).toBe('invalid_params')
    const retried = await person.call<{ assignment: string }>('ticket.retry', { id: ticket.id, recipe: 'claude' })
    expect(f.reroute).toHaveBeenCalledWith(ticket.id, 'claude')
    expect(retried.assignment).not.toBe(w.assignment)
    // A handoff of a running Ticket ends its Assignment and starts one under the new recipe, with the closure recorded.
    f.h.launch()
    const handed = await person.call<{ assignment: string; closure: string }>('ticket.handoff', { id: ticket.id, to: 'fake' })
    expect(handed.closure).toBe('handed_off_to:fake')
    expect(f.reroute).toHaveBeenLastCalledWith(ticket.id, 'fake')
    const after = f.h.store.tickets.get(ticket.id)!
    expect(after.ended).toBeUndefined()
    expect(after.assignments.at(-1)!.id).toBe(handed.assignment)
    expect(after.assignments.at(-2)!.endedReason).toBe('retried')
    const events = await person.call<{ events: { type: string; data: { closure?: string } }[]; bindings: { assignment: string }[] }>('ticket.show', { id: ticket.id })
    expect(events.events.find(item => item.type === 'ticket.handoff')!.data.closure).toBe('handed_off_to:fake')
    expect(events.bindings[0]!.assignment).toBe(w.assignment)
  })

  it('blocks a Ticket with an open question its worker is told of, and resolves it with an answer', async () => {
    const f = await setup()
    const person = await f.connect()
    const ticket = await f.ticket()
    const blocked = await person.call<{ attention: { question: string } }>('ticket.block', { id: ticket.id, on: 'tk-db', why: 'needs the new schema' })
    expect(blocked.attention.question).toBe('Blocked on tk-db: needs the new schema')
    const stored = f.h.store.tickets.get(ticket.id)!
    expect(stored.attention?.question).toBe('Blocked on tk-db: needs the new schema')
    expect(stored.inputs.some(input => input.kind === 'trigger' && input.human)).toBe(true)
    const needs = await person.call<{ rows: unknown[][]; columns: string[] }>('view', { name: 'needs-me' })
    expect(needs.rows.map(row => row[needs.columns.indexOf('id')])).toEqual([ticket.id])
    expect(await person.call('ticket.resolve', { id: ticket.id, text: 'The schema landed.' })).toMatchObject({ resolved: 'Blocked on tk-db: needs the new schema' })
    expect(f.h.store.tickets.get(ticket.id)!.attention).toBeUndefined()
    expect((await failure(person.call('ticket.resolve', { id: ticket.id }))).kind).toBe('conflict')
  })
})

describe('views and status', () => {
  it('lists a blocked worker in needs-me, the running one in running, and events in recent; --sql only returns the query', async () => {
    const f = await setup()
    const person = await f.connect()
    const quiet = await f.ticket('tidy the changelog', 'tidy-changelog')
    const stuck = await f.ticket('fix the README', 'fix-readme')
    await f.worker(quiet)
    const w = await f.worker(stuck, { lastStatus: 'blocked' })
    const needs = await person.call<{ columns: string[]; rows: unknown[][]; sql: string }>('view', { name: 'needs-me' })
    const column = (name: string) => needs.columns.indexOf(name)
    expect(needs.rows).toHaveLength(1)
    expect(needs.rows[0]![column('id')]).toBe(stuck.id)
    expect(needs.rows[0]![column('worker')]).toBe(w.name)
    expect(needs.rows[0]![column('why')]).toBe('blocked')
    expect(needs.sql).toContain('FROM ticket t')
    const running = await person.call<{ rows: unknown[][] }>('view', { name: 'running' })
    expect(running.rows).toHaveLength(2)
    const recent = await person.call<{ columns: string[]; rows: unknown[][] }>('view', { name: 'recent', limit: 5 })
    expect(recent.columns).toEqual(['seq', 'at', 'type', 'ticket', 'thread', 'run'])
    expect(await person.call('view', { name: 'held', sql: true })).toMatchObject({ rows: [], sql: expect.stringContaining('FROM decision d') })
    expect(await person.call('view', { name: 'parked' })).toMatchObject({ name: 'parked', rows: [] })
    expect((await failure(person.call('view', { name: 'everything' }))).kind).toBe('invalid_params')
    // A person who answered a failed report takes it off needs-me (the TS half of the view).
    f.h.store.set(KV.hc.binding(w.assignment), { ...f.h.store.get(KV.hc.binding(w.assignment))!, lastStatus: 'idle' })
    f.h.engine.report(quiet.id, { state: 'failed', summary: 'tests red' })
    const failed = await person.call<{ rows: unknown[][] }>('view', { name: 'needs-me' })
    expect(failed.rows.map(row => row[column('id')])).toEqual([quiet.id])
    await person.call('say', { text: 'try again with the fixture', to: quiet.id })
    expect((await person.call<{ rows: unknown[][] }>('view', { name: 'needs-me' })).rows).toEqual([])
  })

  it('shows a held launch with why it waits, hc, counts and the web port', async () => {
    const f = await setup()
    const ticket = await f.ticket()
    f.holds.push({ assignment: ticket.assignments.at(-1)!.id, ticket: ticket.id, reason: 'hc is not reachable: the core is down' })
    const status = await (await f.connect()).call<Record<string, unknown>>('status')
    expect(status).toMatchObject({ paused: false, workers: { running: 1, held: [{ reason: 'hc is not reachable: the core is down', ticket: ticket.id }] },
      hc: { connected: true, core: f.fake.coreId, version: '0.1.22' }, counts: { open: 1, running: 1, needsMe: 0 },
      needsMe: [], web: { port: 4321 } })
    // There is no brain to name and no candidate counted: nobody decides what the rules admit.
    expect(status).not.toHaveProperty('brain')
    expect(status.counts).not.toHaveProperty('evaluating')
  })

  it('lists the Sources that are on with their health, and each Ticket that needs a person with why', async () => {
    const f = await setup()
    const person = await f.connect()
    expect((await person.call<{ sources: unknown[] }>('status')).sources).toEqual([{ id: 'direct', state: 'unreported', detail: '' }])
    f.h.sources.register({ kind: 'probe', title: { zh: '探针', en: 'Probe' }, description: { zh: '', en: '' }, health: ['probe'], schema: z.object({}).strict(), fields: [] })
    f.h.sources.healthEntries(['probe']).get('probe')!.set({ state: 'error', detail: 'cannot reach the probe' })
    const ticket = await f.ticket()
    f.h.engine.report(ticket.id, { state: 'progress', summary: 'Working', question: 'Which branch?' })
    expect(await person.call('status')).toMatchObject({
      sources: [{ id: 'direct', state: 'unreported', detail: '' }, { id: 'probe', state: 'error', detail: 'cannot reach the probe' }],
      counts: { open: 1, needsMe: 1 },
      needsMe: [{ kind: 'ticket', id: ticket.id, why: ['attention'], question: 'Which branch?' }] })
  })

  it('pauses and resumes with a reason, as the person', async () => {
    const f = await setup()
    const person = await f.connect()
    expect((await failure(person.call('pause', {}))).kind).toBe('invalid_params')
    expect(await person.call('pause', { reason: 'lunch' })).toEqual({ paused: true })
    expect(f.floor.paused()).toBe(true)
    expect(await person.call('resume')).toEqual({ paused: false })
    const recent = await person.call<{ rows: unknown[][] }>('view', { name: 'recent' })
    expect(recent.rows.map(row => row[2])).toEqual(expect.arrayContaining(['floor.paused', 'floor.resumed']))
  })
})

describe('requests, workers, tools', () => {
  it('has no eval method: a request is admitted by rule, so nothing waits for a decision', async () => {
    const f = await setup()
    const person = await f.connect()
    for (const method of ['eval.ls', 'eval.read', 'eval.decide']) {
      expect(Object.keys(METHODS), method).not.toContain(method)
      expect((await failure(person.call(method))).kind, method).toBe('not_found')
    }
  })

  it('takes the recipe a request names over the table, and the Trigger carries it for the executor', async () => {
    const f = await setup()
    const person = await f.connect()
    const said = await person.call<{ trigger: string }>('say', { text: 'run this elsewhere', recipe: 'other' })
    expect(f.floor.store.triggers.get(said.trigger)?.meta).toMatchObject({ recipe: 'other' })
    expect((await failure(person.call('say', { text: 'x', recipe: 'Not A Name' }))).kind).toBe('invalid_params')
  })

  it('lists, reads and guards sends to the floor\'s own workers: a blocked program refuses with kind blocked', async () => {
    const f = await setup()
    const person = await f.connect()
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const ps = await person.call<{ worker: string; hc: { state: string } }[]>('ps')
    expect(ps).toEqual([expect.objectContaining({ worker: w.name, ticket: ticket.id, hc: expect.objectContaining({ state: 'live' }) })])
    f.fake.print(w.address, 'hello from the worker')
    expect(await person.call('worker.read', { worker: w.name })).toMatchObject({ address: w.address, text: expect.stringContaining('hello from the worker') })
    expect(await person.call('worker.send', { worker: w.name, text: 'status?' })).toMatchObject({ worker: w.name })
    f.fake.reportStatus(w.address, 'blocked', { kind: 'permission' })
    expect(await failure(person.call('worker.send', { worker: w.name, text: 'go on' }))).toMatchObject({ kind: 'blocked', data: { hc: 'blocked' } })
    expect(f.fake.peek(w.address).state).toBe('live')
    expect((await failure(person.call('worker.send', { worker: 'fl-nobody', text: 'x' }))).kind).toBe('not_found')
    // A terminal without this floor's label is never typed into.
    const foreign = await f.fake.run({ argv: ['sh'], cwd: '/', env: {}, outlive_parent: true, no_parent: true, no_notify: true, labels: { owner: 'tom' }, name: 'tom-shell' })
    f.h.store.set(KV.workers.binding('tom-shell'), { worker: 'tom-shell', core: f.fake.coreId, address: foreign.address, recipe: 'claude', role: 'worker',
      restore: 'fresh', boundAt: new Date().toISOString() })
    expect((await failure(person.call('worker.send', { worker: 'tom-shell', text: 'x' }))).kind).toBe('forbidden')
  })

  it('answers a permission prompt through hc keys, for a person only, and only while the terminal is blocked on one', async () => {
    const f = await setup()
    const person = await f.connect()
    const ticket = await f.ticket()
    const w = await f.worker(ticket, { harness: 'claude' })
    expect((await failure(person.call('approval.answer', { worker: w.name, decision: 'approve' }))).kind).toBe('conflict')
    f.fake.reportStatus(w.address, 'blocked', { kind: 'question', msg: 'proceed?' })
    expect(await failure(person.call('approval.answer', { worker: w.name, decision: 'approve' }))).toMatchObject({ kind: 'conflict', hint: expect.stringContaining('question') })
    // Claude's folder-trust dialog is a permission too, but its choices carry no numbers and its cursor starts on "No, exit":
    // a digit would not answer it, so an approval is refused and nothing is pressed.
    f.fake.print(w.address, 'Do you trust the files in this folder?\n❯ No, exit\n  Yes, I trust this folder')
    f.fake.reportStatus(w.address, 'blocked', { kind: 'permission', msg: 'trust this folder' })
    expect(await failure(person.call('approval.answer', { worker: w.name, decision: 'approve' }))).toMatchObject({ kind: 'conflict', hint: expect.stringContaining('down, then Enter') })
    expect(f.pressed).toEqual([])
    // A numbered prompt takes the digit alone: no Enter follows it into whatever the program shows next.
    f.fake.print(w.address, 'Do you want to proceed?\n❯ 1. Yes\n  2. Yes, and don\'t ask again\n  3. No')
    f.fake.reportStatus(w.address, 'blocked', { kind: 'permission', msg: 'Bash: git push' })
    expect(await person.call('approval.answer', { worker: w.name, decision: 'approve' })).toMatchObject({ worker: w.name, decision: 'approve', keys: ['1'], asked: 'Bash: git push' })
    expect(await person.call('approval.answer', { worker: w.name, decision: 'deny' })).toMatchObject({ keys: ['esc'] })
    expect(f.pressed).toEqual([{ terminal: w.address, keys: ['1'] }, { terminal: w.address, keys: ['esc'] }])
    // The answer is for the prompt it looked at: one that changes while the screen is read is not pressed into. The status is read,
    // then the screen (an await), then the keys; Claude can show its next queued dialog in between (a real worker does).
    const read = f.fake.read.bind(f.fake)
    const whileRead = (next: () => void) => vi.spyOn(f.fake, 'read').mockImplementationOnce(async (...args) => {
      const text = await read(...args)
      next()
      return text
    })
    f.fake.print(w.address, 'Do you want to proceed?\n❯ 1. Yes\n  2. No')
    f.fake.reportStatus(w.address, 'blocked', { kind: 'permission', msg: 'Bash: echo one' })
    whileRead(() => { f.fake.reportStatus(w.address, 'blocked', { kind: 'permission', msg: 'Bash: git push --force' }) })
    expect(await failure(person.call('approval.answer', { worker: w.name, decision: 'approve' }))).toMatchObject({ kind: 'conflict', message: expect.stringContaining('changed') })
    // The same question asked again after the program went back to work is another prompt too: it is another turn.
    whileRead(() => {
      f.fake.reportStatus(w.address, 'working')
      f.fake.reportStatus(w.address, 'blocked', { kind: 'permission', msg: 'Bash: git push --force' })
    })
    expect(await failure(person.call('approval.answer', { worker: w.name, decision: 'approve' }))).toMatchObject({ kind: 'conflict', message: expect.stringContaining('changed') })
    vi.restoreAllMocks()
    expect(f.pressed).toHaveLength(2)
    // Looking again answers the prompt that is there now, and says which.
    expect(await person.call('approval.answer', { worker: w.name, decision: 'approve' })).toMatchObject({ asked: 'Bash: git push --force', keys: ['1'] })
    f.pressed.pop()
    // A harness with no known answer keys is refused, not guessed at.
    const other = await f.worker(await f.ticket('another', 'another'), { harness: 'codex' })
    f.fake.reportStatus(other.address, 'blocked', { kind: 'permission' })
    expect((await failure(person.call('approval.answer', { worker: other.name, decision: 'approve' }))).kind).toBe('unavailable')
    // A worker is no person: the table refuses its call, and nothing is pressed.
    const asWorker = await f.connect({ terminal: w.address, token: w.token })
    expect((await failure(asWorker.call('approval.answer', { worker: w.name, decision: 'approve' }))).kind).toBe('forbidden')
    expect(f.pressed).toHaveLength(2)
  })

  it('lists and checks recipes against hc templates and the host', async () => {
    const f = await setup()
    const person = await f.connect()
    const recipes = await person.call<{ name: string; default: boolean }[]>('recipe.ls')
    expect(recipes.map(item => item.name).sort()).toEqual(['claude', 'fake', 'ghost', 'stand-in'])
    expect(await person.call('recipe.show', { name: 'fake' })).toMatchObject({ name: 'fake', harness: 'fake' })
    const checks = await person.call<{ name: string; ok: boolean; problems: string[] }[]>('recipe.check')
    const by = Object.fromEntries(checks.map(item => [item.name, item]))
    expect(by.claude!.ok).toBe(true)
    expect(by.ghost!.problems).toEqual(['hc has no template ghost (it has claude)', 'cwd /nonexistent/ghost is not an existing directory'])
    expect((await failure(person.call('recipe.show', { name: 'nope' }))).kind).toBe('not_found')
  })

  it('says plainly what is wrong when a recipe\'s harness is missing, and passes one that is there', async () => {
    const f = await setup()
    const person = await f.connect()
    const { recipes } = f.configValue
    const [node, nodeDir] = [basename(process.execPath), dirname(process.execPath)]
    f.writeConfig({ ...f.configValue, recipes: { ...recipes,
      absent: { harness: 'claude', argv: ['/nonexistent/bin/claude', '{brief}'] },
      lost: { harness: 'claude', argv: ['no-such-harness-here', '{brief}'], env: { PATH: '/nonexistent/bin' } },
      unpathed: { harness: 'claude', argv: [node, '{brief}'] },
      relative: { harness: 'claude', argv: ['bin/claude', '{brief}'] },
      there: { harness: 'claude', argv: [process.execPath, '{brief}'] },
      // A name is found on the PATH the worker gets, its recipe's env PATH as written (a Nix store directory included).
      pathed: { harness: 'claude', argv: [node, '{brief}'], env: { PATH: `/nonexistent/bin:${nodeDir}` } },
      modelled: { harness: 'claude', model: 'opus', argv: [process.execPath, '--model', '{model}', '{brief}'] } } })
    await person.call('recipe.reload')
    const checks = await person.call<{ name: string; ok: boolean; problems: string[] }[]>('recipe.check')
    const by = Object.fromEntries(checks.map(item => [item.name, item]))
    expect(by.absent!.ok).toBe(false)
    expect(by.absent!.problems).toEqual(['the harness program /nonexistent/bin/claude is not installed (no such file); install it there, or point argv[0] at it'])
    expect(by.lost!.problems).toEqual(['the harness program no-such-harness-here is not on the PATH a worker gets (/nonexistent/bin); use an absolute path in argv[0]'])
    // This floor's host passes no PATH on (no passEnv PATH, no env PATH), so a bare name has nothing to be found on.
    expect(by.unpathed!.problems).toEqual([`the harness program ${node} is a name, and a worker gets no PATH to find it on; use an absolute path in argv[0]`])
    expect(by.relative!.problems).toEqual(['the harness program bin/claude is a relative path; use an absolute path in argv[0]'])
    expect(by.there).toEqual({ name: 'there', ok: true, problems: [] })
    expect(by.pathed).toEqual({ name: 'pathed', ok: true, problems: [] })
    expect(by.modelled!.ok).toBe(true)
    // A recipe that reads {model} and names none is refused when the file loads.
    f.writeConfig({ ...f.configValue, recipes: { ...recipes, modelless: { harness: 'claude', argv: [process.execPath, '--model', '{model}'] } } })
    expect((await failure(person.call('recipe.reload'))).message).toMatch(/modelless: argv reads \{model\}, but the recipe names no model/)
  })

  it('reloads the recipes from floor.jsonc: a new recipe and default arrive at once, a broken file keeps the old set', async () => {
    const f = await setup()
    const person = await f.connect()
    const names = async () => (await person.call<{ name: string; default: boolean }[]>('recipe.ls')).map(row => `${row.name}${row.default ? '*' : ''}`)
    const before = await names()
    expect(before).toEqual(['stand-in*', 'fake', 'claude', 'ghost'])
    // Unchanged file: nothing added, removed or changed.
    expect(await person.call('recipe.reload')).toMatchObject({ path: f.configPath, added: [], removed: [], changed: [], notReloaded: [] })
    // A new recipe, a new default, a changed recipe, and an executor block the reload does not apply.
    const { recipes } = f.configValue
    f.writeConfig({ ...f.configValue, defaultRecipe: 'fake-two', executor: { watchSeconds: 5 },
      recipes: { ...recipes, fake: { ...recipes.fake, caveat: 'changed' }, 'fake-two': { harness: 'fake', argv: ['node', 'fake-worker.mjs', '{brief}'] } } })
    const reload = await person.call<Record<string, unknown>>('recipe.reload')
    expect(reload).toMatchObject({ recipes: ['stand-in', 'fake', 'claude', 'ghost', 'fake-two'], defaultRecipe: 'fake-two', previousDefault: 'stand-in',
      added: ['fake-two'], removed: [], changed: ['fake'], notReloaded: ['executor'] })
    expect(reload.note).toContain('executor changed in the file and take effect at the next restart')
    expect(await names()).toEqual(['stand-in', 'fake', 'claude', 'ghost', 'fake-two*'])
    expect(await person.call('recipe.show', { name: 'fake' })).toMatchObject({ caveat: 'changed' })
    const loaded = await names()
    // Not JSONC, not a floor config, a recipe recipeProblems refuses: invalid_params with the problems, the set unchanged.
    for (const [broken, problem] of [
      ['{ "owner": ', /is not JSONC/],
      [{ ...f.configValue, defaultRecipe: 'nope' }, /defaultRecipe nope names no recipe/],
      [{ ...f.configValue, recipes: { ...recipes, odd: { harness: 'x', argv: ['x', '{nope}'], env: { API_TOKEN: '1' } } } }, /odd: unknown placeholder \{nope\}.*odd: env API_TOKEN looks like a credential/],
    ] as const) {
      f.writeConfig(broken)
      const refused = await failure(person.call('recipe.reload'))
      expect(refused.kind).toBe('invalid_params')
      expect(refused.message).toMatch(problem)
      expect(refused.message).toContain('the floor keeps its 5 recipes')
      expect(refused.data).toMatchObject({ path: f.configPath, problems: expect.arrayContaining([expect.any(String)]) })
      expect(await names()).toEqual(loaded)
    }
    // A worker of a recipe the file removes keeps running, and the answer names it.
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const { fake: _removed, ...rest } = recipes
    f.writeConfig({ ...f.configValue, recipes: rest })
    expect(await person.call('recipe.reload')).toMatchObject({ removed: ['fake', 'fake-two'], defaultRecipe: 'stand-in',
      orphaned: [{ worker: w.name, recipe: 'fake' }] })
    expect(f.h.store.get(KV.hc.binding(w.assignment))!.state).toBe('running')
    // The method takes no params, and a worker may not call it.
    expect((await failure(person.call('recipe.reload', { path: '/etc/passwd' }))).kind).toBe('invalid_params')
    const worker = await f.connect({ terminal: w.address, token: w.token })
    expect((await failure(worker.call('recipe.reload'))).kind).toBe('forbidden')
  })

  it('lists and calls the caller\'s tools; workflow methods are unavailable while the workflow Source is off', async () => {
    const f = await setup()
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const worker = await f.connect({ terminal: w.address, token: w.token })
    const listing = await worker.call<{ tools: { name: string }[] }>('tools.list')
    expect(listing.tools.map(tool => tool.name)).toContain('orchestrator_report')
    const result = await worker.call<{ content: { text: string }[]; isError?: boolean }>('tools.call',
      { name: 'orchestrator_report', arguments: { state: 'progress', summary: 'halfway' } })
    expect(result.isError).toBeUndefined()
    expect(f.h.store.tickets.get(ticket.id)!.assignments.at(-1)!.report?.summary).toBe('halfway')
    expect((await failure((await f.connect()).call('tools.list'))).kind).toBe('forbidden')
    expect((await failure((await f.connect()).call('workflow.ls'))).kind).toBe('unavailable')
  })

  it('describes report\'s state on the command table by the states the report tool takes', async () => {
    const f = await setup()
    const w = await f.worker(await f.ticket())
    const worker = await f.connect({ terminal: w.address, token: w.token })
    const listing = await worker.call<{ tools: { name: string; inputSchema: { properties: { state: { enum: string[] } } } }[] }>('tools.list')
    const states = listing.tools.find(tool => tool.name === 'orchestrator_report')!.inputSchema.properties.state.enum
    expect(PARAMS['report']!['state']!.description).toBe(`${states.slice(0, -1).join(', ')} or ${states.at(-1)}.`)
  })
})

describe('events.watch', () => {
  it('streams event rows after since, until the connection closes', async () => {
    const f = await setup()
    const person = await f.connect()
    const seen: { type: string; seq: number }[] = []
    const watcher = await f.connect()
    const stream = await watcher.subscribe<{ since: number }>('events.watch', {}, item => { seen.push(item as { type: string; seq: number }) })
    await person.call('pause', { reason: 'watch me' })
    await person.call('resume')
    await expect.poll(() => seen.map(item => item.type)).toEqual(['floor.paused', 'floor.resumed'])
    expect(seen[0]!.seq).toBeGreaterThan(stream.result.since)
    // A second watcher from 0 sees the whole log in order.
    const replay: number[] = []
    await (await f.connect()).subscribe('events.watch', { since: 0 }, item => { replay.push((item as { seq: number }).seq) })
    await expect.poll(() => replay.length).toBeGreaterThanOrEqual(2)
    expect(replay).toEqual([...replay].sort((a, b) => a - b))
    stream.close()
  })
})

describe('events.watch when a read fails', () => {
  it('reports the failure to onError and closes that watcher, as the relay feed does, and leaves the other connections', async () => {
    const f = await setup()
    const other = await f.connect()
    // A row whose value is not JSON: the poll that reads it throws.
    f.h.store.db.prepare('INSERT INTO event (at, type, value) VALUES (?,?,?)').run(new Date().toISOString(), 'test.garbled', '{not json')
    const broken = await f.connect()
    const closed = broken.subscribe('events.watch', { since: 0 }, () => {}).then(() => broken.closed)
    expect(await closed).toBe('the connection closed')
    expect(f.errors).toHaveLength(1)
    expect(String(f.errors[0])).toMatch(/JSON/)
    f.errors.length = 0
    // A connection with no stream stays open: a call on it still answers.
    expect(await other.call('status')).toMatchObject({ paused: false })
  })
})

describe('the agency of Tickets and workers', () => {
  /** Two accepted Tickets: one of the design agency, one that names no agency (a Ticket written before the field existed). */
  async function twoAgencies(f: ControlFixture) {
    const designed = await f.ticket('draw the logo', 'draw-the-logo')
    const plain = await f.ticket('tidy the changelog', 'tidy-the-changelog')
    f.h.store.tickets.save({ ...designed, agency: 'design' })
    return { designed, plain }
  }

  it('shows the agency on each Ticket of `ticket ls`, the master agency\'s where none is recorded, and filters by it', async () => {
    const f = await setup()
    const person = await f.connect()
    const { designed, plain } = await twoAgencies(f)
    const all = await person.call<{ id: string; agency: string }[]>('ticket.ls')
    expect(Object.fromEntries(all.map(row => [row.id, row.agency]))).toEqual({ [designed.id]: 'design', [plain.id]: 'master' })
    expect((await person.call<{ id: string }[]>('ticket.ls', { agency: 'design' })).map(row => row.id)).toEqual([designed.id])
    expect((await person.call<{ id: string }[]>('ticket.ls', { agency: 'master' })).map(row => row.id)).toEqual([plain.id])
    expect(await person.call('ticket.ls', { agency: 'humanities' })).toEqual([])
  })

  it('shows the agency on each worker of `ps` and filters by it', async () => {
    const f = await setup()
    const person = await f.connect()
    const { designed, plain } = await twoAgencies(f)
    const a = await f.worker(designed), b = await f.worker(plain)
    const rows = await person.call<{ worker: string; agency: string }[]>('ps')
    expect(Object.fromEntries(rows.map(row => [row.worker, row.agency]))).toEqual({ [a.name]: 'design', [b.name]: 'master' })
    expect((await person.call<{ worker: string }[]>('ps', { agency: 'design' })).map(row => row.worker)).toEqual([a.name])
  })
})
