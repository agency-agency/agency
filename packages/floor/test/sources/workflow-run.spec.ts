// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/workflow-run.spec.ts
// Changed: on `workflow-host.ts` with no seeded settings: the run's admission accepts each node, so no case accepts one, and a held node is a person's hold before that admission ran; labels are `floor.run`; the no-answer summary is the hc executor's; a node whose Ticket follows a pull request answers at its merge.
// Workflow runs on the floor fixture: the fixture's three nodes, restarts at each point of a run, held nodes, failed nodes,
// later attempts, unsubscribed Threads, filtered nodes, and the parts a node is made of.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { threadKey, type Trigger } from '@factory-floor/core'
import { LABEL } from '@factory-floor/hc'
import { noAnswerSummary } from '../../src/executor/summary.ts'
import { SettingsSchema } from '../../src/policy.ts'
import { NODE_FAILURE, settle, TicketBackend, TicketWaiter } from '../../src/sources/workflow-backend.ts'
import { nodeOf, RETRY_NOTE, SCHEMA_INSTRUCTION } from '../../src/sources/workflow-trigger.ts'
import { newDirectory } from '../fixture.ts'
import { FIXTURE, neverStopped, running, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

const B1 = '{"a1": "alpha t", "a2": "beta t"}'
const RESULT = { a1: 'DONE', a2: 'DONE', b1: { a1: 'alpha t', a2: 'beta t' } }
const lines = (h: WorkflowHost, run: string) => h.journal(run).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
/** The node Triggers a host raised, in order. */
const raised = (h: WorkflowHost): Trigger[] => h.receive.mock.calls.map(([trigger]) => trigger)

let directories: string[] = [], hosts: WorkflowHost[] = []
function start(directory = newDirectory(), options?: Parameters<typeof workflowHost>[1]) {
  if (!directories.includes(directory)) directories.push(directory)
  const host = workflowHost(directory, options)
  hosts.push(host)
  return { host, directory }
}
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop().catch(() => {})
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
/** Starts the fixture and runs its first wave to both results, leaving b1 raised. */
async function firstWave(h: WorkflowHost, cwd: string) {
  await h.started
  const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd, args: { tag: 't' } })
  await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
  await until(() => raised(h).some(trigger => trigger.meta.label === 'b1'))
  return run
}

describe('workflow runs', () => {
  it('W0 three-node fixture completes with exactly three Triggers', async () => {
    const { host: h, directory } = start()
    const run = await firstWave(h, directory)
    const journal = lines(h, run)
    const b1 = journal.findIndex(line => line.type === 'started' && line.label === 'b1')
    expect(journal.slice(0, b1).filter(line => line.type === 'result')).toHaveLength(2)
    await h.report('b1', B1)
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: RESULT })
    expect(h.received()).toEqual([['a1', 'stored'], ['a2', 'stored'], ['b1', 'stored']])
    expect(h.executor.start).toHaveBeenCalledTimes(3)
    expect(h.store.tickets.list().map(ticket => ticket.assignments.length)).toEqual([1, 1, 1])
    // Each node tells the Executor its directory and labels, and runs on its own Thread.
    const trigger = raised(h)[0]!
    expect(trigger.meta).toMatchObject({ kind: 'workflow-node', run, cwd: directory, labels: { [LABEL.run]: run } })
    expect(new Set(raised(h).map(item => item.threads[0]!.id)).size).toBe(3)
    expect(h.store.threads.get(threadKey(trigger.threads[0]!))?.meta).toMatchObject({ label: 'fixture-3 · a1', facts: { run: { value: run } } })
    expect(h.runs.status(run)[0]!.nodes.map(node => [node.label, node.state])).toEqual([['a1', 'done'], ['a2', 'done'], ['b1', 'done']])
  })
  it('K1 floor killed while b1 runs: no new Trigger, Ticket or launch after restart', async () => {
    const { host: h1, directory } = start()
    const run = await firstWave(h1, directory)
    await running(h1, 'b1')
    expect(h1.executor.start).toHaveBeenCalledTimes(3)
    await h1.stop()
    const { host: h2 } = start(directory)
    await h2.started
    await until(() => h2.receive.mock.calls.length === 1)
    // a1 and a2 answer from the journal; b1 raises its own Trigger again, which the Engine already has.
    expect(h2.received()).toEqual([['b1', 'duplicate']])
    expect(h2.store.tickets.list()).toHaveLength(3)
    await h2.report('b1', B1)
    await until(() => h2.run(run)?.state !== 'running')
    expect(h2.run(run)).toMatchObject({ state: 'completed', result: RESULT })
    expect(h2.executor.start).not.toHaveBeenCalled()
  })
  it('K2 killed after a2\'s result line and before b1 reaches the Engine: b1 is raised once', async () => {
    const { host: h1, directory } = start()
    await h1.started
    const take = h1.receive.getMockImplementation()!
    // The process dies as b1's Trigger is on its way to the Engine.
    h1.receive.mockImplementation(trigger => trigger.meta.label === 'b1' ? (h1.runs.stop(), new Promise<never>(() => {})) as never : take(trigger))
    const { run_id: run } = h1.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await h1.report('a1', 'DONE'); await h1.report('a2', 'DONE')
    await until(() => h1.receive.mock.calls.length === 3)
    await h1.stop()
    const { host: h2 } = start(directory)
    await until(() => h2.receive.mock.calls.length === 1)
    expect(h2.received()).toEqual([['b1', 'stored']])
    const ids = [...raised(h1), ...raised(h2)].filter(item => item.meta.label === 'b1').map(item => item.id)
    expect(new Set(ids).size).toBe(1)
    await h2.report('b1', B1)
    await until(() => h2.run(run)?.state !== 'running')
    expect(h2.run(run)).toMatchObject({ state: 'completed', result: RESULT })
  })
  it('K3 killed after b1\'s Ticket ended and before its result line: b1 settles from the Ticket', async () => {
    const { host: h1, directory } = start()
    const run = await firstWave(h1, directory)
    await running(h1, 'b1')
    h1.runs.stop()
    await h1.report('b1', B1)
    expect(lines(h1, run).filter(line => line.type === 'result')).toHaveLength(2)
    await h1.stop()
    const { host: h2 } = start(directory)
    await until(() => h2.run(run)?.state !== 'running')
    expect(h2.received()).toEqual([['b1', 'duplicate']])
    expect(h2.executor.start).not.toHaveBeenCalled()
    expect(lines(h2, run).filter(line => line.type === 'result')).toHaveLength(3)
    expect(h2.run(run)).toMatchObject({ state: 'completed', result: RESULT })
  })
  it('K4 a held node waits and the same Trigger proceeds once requeued, admitted by its run', async () => {
    // The Ticket waiter reads pollMs each time it schedules a poll, so counting the reads counts the polls it scheduled.
    let polls = 0
    const { host: h, directory } = start(undefined, { config: { pollMs: { get: () => { polls += 1; return 5 } } } })
    const held = h.holdOn('b1')
    const run = await firstWave(h, directory)
    const b1 = await held
    // Five polls later the node still waits: holding it is no failure and raises nothing new.
    const from = polls
    await until(() => polls > from + 5)
    expect(h.run(run)?.state).toBe('running')
    expect(h.journal(run)).not.toContain('"type":"failed"')
    expect(h.runs.status(run)[0]!.nodes.find(node => node.label === 'b1')).toMatchObject({ state: 'held', trigger_id: b1 })
    expect(h.store.tickets.list()).toHaveLength(2)
    h.requeue(b1)
    expect(h.runs.status(run)[0]!.nodes.find(node => node.label === 'b1')?.state).toBe('offered')
    await h.report('b1', B1)
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: RESULT })
    expect(raised(h).map(item => item.id).filter(id => id === b1)).toHaveLength(1)
    expect(h.candidates).toEqual([])
    neverStopped(h)
  })
  it('K5 a node whose unit fails returns null and is not retried', async () => {
    const { host: h, directory } = start()
    const run = await firstWave(h, directory)
    await h.report('b1', 'the files were missing', 'failed')
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { a1: 'DONE', a2: 'DONE', b1: null } })
    expect(lines(h, run).find(line => line.type === 'failed')).toMatchObject({ error: 'workflow node failed: the files were missing' })
    expect(h.received()).toHaveLength(3)
  })
  it('offers a node again as its next attempt, on the same Thread, when its reply misses its schema and maxAttempts allows', async () => {
    const { host: h, directory } = start(undefined, { config: { maxAttempts: 2 } })
    const run = await firstWave(h, directory)
    await running(h, 'b1')
    // The second attempt's admission waits, so status reads it before it has a Ticket.
    const release = h.blockAdmission(node => node === 'b1')
    await h.report('b1', 'Both files say alpha and beta.')
    await until(() => raised(h).length === 4)
    const [first, second] = raised(h).slice(2)
    expect([first!.meta.attempt, second!.meta.attempt]).toEqual([1, 2])
    expect(second!.threads).toEqual(first!.threads)
    // Status traces the node's latest attempt, not the Ticket of the one before.
    expect(h.runs.status(run)[0]!.nodes.find(node => node.label === 'b1')).toMatchObject({ state: 'offered', trigger_id: second!.id })
    // The second attempt's new worker is told why the first was not accepted, before the schema instruction, which stays last.
    const [prompt, schema] = first!.text.split(`\n\n${SCHEMA_INSTRUCTION}`)
    const head = `${prompt!}\n\n${RETRY_NOTE} `, tail = `\n\n${SCHEMA_INSTRUCTION}${schema!}`
    expect(first!.text).not.toContain(RETRY_NOTE)
    expect(second!.text.startsWith(head) && second!.text.endsWith(tail)).toBe(true)
    expect(second!.text.slice(head.length, -tail.length)).toMatch(/^\S[^\n]*$/)
    release()
    await h.report('b1', B1)
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: RESULT })
    expect(h.store.tickets.list()).toHaveLength(4)
  })
  it('a node whose Thread is unsubscribed once admitted still settles when its Ticket ends', async () => {
    const { host: h, directory } = start()
    const run = await firstWave(h, directory)
    const b1 = raised(h).find(item => item.meta.label === 'b1')!
    await running(h, 'b1')
    const ticket = h.ticketOf('b1')!
    // As `orchestrator_thread_unsubscribe` does.
    expect(h.engine.unsubscribe(threadKey(b1.threads[0]!))).toBe(true)
    const node = () => h.runs.status(run)[0]!.nodes.find(item => item.label === 'b1')
    await until(() => node()?.state === 'ticket')
    expect(node()).toMatchObject({ trigger_id: b1.id, ticket_id: ticket.id })
    await h.report('b1', B1)
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: RESULT })
    expect(node()).toMatchObject({ state: 'done', ticket_id: ticket.id })
  })
  it('status names a node\'s latest attempt after maxAttempts is lowered', async () => {
    const { host: h1, directory } = start(undefined, { config: { maxAttempts: 2 } })
    const run = await firstWave(h1, directory)
    await h1.report('b1', 'Both files say alpha and beta.')
    await until(() => raised(h1).length === 4)
    const second = raised(h1).at(-1)!.id
    expect(second).toMatch(/-a2$/)
    await h1.stop()
    const { host: h2 } = start(directory, { config: { maxAttempts: 1 } })
    await h2.started
    expect(h2.runs.status(run)[0]!.nodes.find(item => item.label === 'b1')).toMatchObject({ trigger_id: second })
  })
  it('K6 a failed node is replayed as null on resume, never re-dispatched', async () => {
    const { host: h1, directory } = start()
    await h1.started
    const { run_id: run } = h1.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await h1.report('a1', 'no disk', 'failed')
    await until(() => lines(h1, run).some(line => line.type === 'failed'))
    await running(h1, 'a2')
    await h1.stop()
    const { host: h2 } = start(directory)
    await until(() => h2.receive.mock.calls.length === 1)
    expect(h2.received()).toEqual([['a2', 'duplicate']])
    await h2.report('a2', 'DONE')
    await h2.report('b1', B1)
    await until(() => h2.run(run)?.state !== 'running')
    expect(h2.run(run)).toMatchObject({ state: 'completed', result: { a1: null, a2: 'DONE', b1: { a1: 'alpha t', a2: 'beta t' } } })
    expect(h2.received().map(([label]) => label)).toEqual(['a2', 'b1'])
  })
  it('a node failure worded like a retryable one is still replayed as null on resume', async () => {
    const { host: h1, directory } = start()
    await h1.started
    const { run_id: run } = h1.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    // "refused" is a word the interpreter retries on resume; a node's own failure is never one of those.
    await h1.report('a1', 'the connection was refused', 'failed')
    await until(() => lines(h1, run).some(line => line.type === 'failed'))
    await running(h1, 'a2')
    await h1.stop()
    const { host: h2 } = start(directory)
    await until(() => h2.receive.mock.calls.length === 1)
    await h2.report('a2', 'DONE')
    await h2.report('b1', B1)
    await until(() => h2.run(run)?.state !== 'running')
    expect(h2.run(run)).toMatchObject({ state: 'completed', result: { a1: null } })
    expect(h2.received().map(([label]) => label)).toEqual(['a2', 'b1'])
  })
  it('a resumed run answers every finished node from the journal, whatever order the nodes finished in', async () => {
    const { host: h1, directory } = start()
    await h1.started
    const script = join(directory, 'reorder.workflow.js')
    writeFileSync(script, `export const meta = { name: 'reorder', description: 'Two items through two stages' }
return await pipeline(['x', 'y'], item => agent('stage1 ' + item, { label: 's1:' + item }), (r, item) => agent('stage2 of ' + item + ' got ' + r, { label: 's2:' + item }))\n`)
    const { run_id: run } = h1.runs.startRun({ script, cwd: directory })
    // The second item finishes both stages before the first item finishes its first.
    await h1.report('s1:y', 'Y')
    await h1.report('s2:y', 'Y2'); await h1.report('s1:x', 'X')
    await running(h1, 's2:x')
    await h1.stop()
    const { host: h2 } = start(directory)
    await until(() => h2.receive.mock.calls.length === 1)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(h2.received()).toEqual([['s2:x', 'duplicate']])
    await h2.report('s2:x', 'X2')
    await until(() => h2.run(run)?.state !== 'running')
    expect(h2.run(run)).toMatchObject({ state: 'completed', result: ['X2', 'Y2'] })
    expect(h2.received()).toEqual([['s2:x', 'duplicate']])
  })
  it('a restart drives no run that already ended: no Trigger, no journal line and no second end', async () => {
    const { host: h1, directory } = start()
    const run = await firstWave(h1, directory)
    await h1.report('b1', B1)
    await until(() => h1.run(run)?.state !== 'running')
    const ended = h1.run(run), journal = h1.journal(run)
    await h1.stop()
    const { host: h2 } = start(directory)
    await h2.started
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(h2.runs.active).toBe(0)
    expect(h2.receive).not.toHaveBeenCalled()
    expect(h2.journal(run)).toBe(journal)
    expect(h2.run(run)).toEqual(ended)
  })
  it('two identical agent() calls are two nodes, each with its own Trigger, Thread and status row', async () => {
    const { host: h, directory } = start()
    await h.started
    const script = join(directory, 'twins.workflow.js')
    writeFileSync(script, `export const meta = { name: 'twins', description: 'Two identical calls' }
return await parallel([() => agent('Same work.', { label: 'twin' }), () => agent('Same work.', { label: 'twin' })])\n`)
    const { run_id: run } = h.runs.startRun({ script, cwd: directory })
    await until(() => raised(h).length === 2)
    const triggers = raised(h)
    expect(triggers.map(item => item.meta.node)).toEqual([expect.stringMatching(/-o1$/), expect.stringMatching(/-o2$/)])
    expect(new Set(triggers.map(item => item.threads[0]!.id)).size).toBe(2)
    await h.report('twin', 'one'); await h.report('twin', 'two')
    await until(() => h.run(run)?.state !== 'running')
    expect([...h.run(run)?.result as string[]].sort()).toEqual(['one', 'two'])
    expect(h.runs.status(run)[0]!.nodes.map(node => [node.node, node.trigger_id, node.state])).toEqual(triggers.map(item => [item.meta.node, item.id, 'done']))
  })
  it('a node the Source filters returns null, and so does one whose Trigger was filtered before a restart', async () => {
    // The workflow Source is installed but off, so the Engine takes its Triggers in as filtered and gives them no Thread.
    const off = { sources: { workflow: { enabled: false } } }
    const { host: h, directory } = start(undefined, { settings: off })
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { a1: null, a2: null, b1: null } })
    expect(lines(h, run).filter(line => line.type === 'failed').map(line => String(line.error))).toEqual(Array(3).fill(expect.stringMatching(/^workflow node filtered: /)))
    // The process dies as the first node is filtered: a resume raises that Trigger again, which the Engine answers duplicate.
    const { host: h1, directory: other } = start(undefined, { settings: off })
    await h1.started
    const take = h1.receive.getMockImplementation()!
    h1.receive.mockImplementation(trigger => { take(trigger); h1.runs.stop(); return new Promise<never>(() => {}) as never })
    const { run_id: killed } = h1.runs.startRun({ script: FIXTURE, cwd: other, args: { tag: 't' } })
    await until(() => h1.receive.mock.calls.length >= 1)
    await h1.stop()
    const { host: h2 } = start(other)
    await until(() => h2.run(killed)?.state !== 'running')
    expect(h2.received()[0]).toEqual(['a1', 'duplicate'])
    expect(h2.run(killed)).toMatchObject({ state: 'completed', result: { a1: null, a2: null, b1: null } })
  })
  it('a next attempt the Source filters returns null, though the attempt before gave the node its Thread', async () => {
    const { host: h, directory } = start(undefined, { config: { maxAttempts: 2 } })
    const run = await firstWave(h, directory)
    await running(h, 'b1')
    // The workflow Source goes off between b1's attempts: the Engine takes the second in as filtered, on the Thread of the first.
    h.store.saveSettings(SettingsSchema.parse({ sources: { workflow: { enabled: false } } }))
    await h.report('b1', 'Both files say alpha and beta.')
    await until(() => h.run(run)?.state !== 'running')
    expect(h.received().slice(2)).toEqual([['b1', 'stored'], ['b1', 'filtered']])
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { a1: 'DONE', a2: 'DONE', b1: null } })
  })
  it('a node whose worker reported ready on the pull request its Ticket follows answers once a person merges it', async () => {
    const { host: h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await running(h, 'a1')
    const a1 = h.ticketOf('a1')!
    h.engine.bindThread(a1.id, { source: 'github', id: '5' }, true)
    await h.report('a1', 'DONE')
    await h.report('a2', 'DONE')
    // The ready report leaves a1 open on its pull request, so b1, which reads a1's answer, waits for the merge.
    await h.settle()
    expect(h.store.tickets.get(a1.id)!.ended).toBeUndefined()
    expect(raised(h).some(trigger => trigger.meta.label === 'b1')).toBe(false)
    h.engine.threadClosed({ source: 'github', id: '5' }, 'merged', new Date().toISOString())
    expect(h.store.tickets.get(a1.id)!.ended).toMatchObject({ outcome: 'merged' })
    await until(() => raised(h).some(trigger => trigger.meta.label === 'b1'))
    await h.report('b1', B1)
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: RESULT })
  })
})
describe('the parts of a node', () => {
  const call = { cid: `c1:${'ab'.repeat(32)}#1`, occurrence: 1, attempt: 1, prompt: 'Work.', opts: {} }
  const done = { id: 'ticket-1', origin: { triggerIds: ['wf:r:n-a1'] }, assignments: [{ report: { state: 'ready', summary: 'done' } }], ended: { outcome: 'completed' } }
  it('a call without a content identity has no node name', () => {
    expect(nodeOf(call)).toBe('abababababababab-o1')
    expect(() => nodeOf({ ...call, cid: undefined })).toThrow('without a content identity')
  })
  it('settle answers a blocked or failed report as a failure capped at 500 characters, and a completed Ticket with no ready report as no result', () => {
    const ticket = (report?: { state: string; summary: string }, ended?: { outcome: string }) =>
      ({ id: 'ticket-1', assignments: [{ ...report && { report } }], ...ended && { ended } }) as never
    expect(settle(ticket({ state: 'progress', summary: 'half way' }), false)).toBeUndefined()
    expect(settle(ticket({ state: 'blocked', summary: 'needs a key' }), false)).toEqual({ error: `${NODE_FAILURE}blocked: needs a key`, agentId: 'ticket-1' })
    expect(settle(ticket({ state: 'failed', summary: 'x'.repeat(800) }), false)!.error).toBe(`${NODE_FAILURE}failed: ${'x'.repeat(500)}`)
    expect(settle(ticket({ state: 'progress', summary: 'half way' }, { outcome: 'completed' }), false)).toEqual({ error: `${NODE_FAILURE}completed: half way`, agentId: 'ticket-1' })
  })
  it('settle answers a ready report on a Ticket that ended merged, and fails one whose pull request closed unmerged', () => {
    const ticket = (state: string, outcome: string) =>
      ({ id: 'ticket-1', assignments: [{ report: { state, summary: 'Opened PR 5.' } }], ended: { outcome } }) as never
    expect(settle(ticket('ready', 'merged'), false)).toEqual({ text: 'Opened PR 5.', agentId: 'ticket-1' })
    expect(settle(ticket('ready', 'closed'), false)).toEqual({ error: `${NODE_FAILURE}closed: Opened PR 5.`, agentId: 'ticket-1' })
    expect(settle(ticket('failed', 'merged'), false)).toEqual({ error: `${NODE_FAILURE}merged: Opened PR 5.`, agentId: 'ticket-1' })
  })
  it('TicketWaiter answers a node whose Ticket already ended at once, and once stopped answers nothing, asked before or after the stop', async () => {
    let ticket: unknown = done
    const source = { threads: { get: () => ({ subscriptions: ['ticket-1'] }) }, tickets: { get: () => ticket, open: () => [] }, state: { get: () => undefined, set: () => {} } } as never
    const first = new TicketWaiter(source, () => 60_000)
    expect(await Promise.race([first.settled('wf:r:n-a1', 'workflow:r:n', false), Promise.resolve('later')])).toEqual({ text: 'done', agentId: 'ticket-1' })
    first.stop()
    ticket = undefined
    const waiter = new TicketWaiter(source, () => 1)
    let answered = 0
    void waiter.settled('wf:r:n-a1', 'workflow:r:n', false).then(() => { answered++ })
    waiter.stop()
    void waiter.settled('wf:r:n-a1', 'workflow:r:n', false).then(() => { answered++ })
    ticket = done
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(answered).toBe(0)
    expect(waiter.size).toBe(0)
  })
  it('a TicketBackend whose Source stopped raises no Trigger: the call parks', async () => {
    const receive = vi.fn()
    const run = { id: 'wf-r', name: 'n', scriptPath: '/s.js', scriptSha256: '', cwd: '/', state: 'running' as const, startedAt: '', seq: 0 }
    const waiter = new TicketWaiter({ threads: { get: () => undefined }, tickets: { get: () => undefined } } as never, () => 1)
    const backend = new TicketBackend({ source: { receive } as never, run, waiter, signal: AbortSignal.abort() })
    let answered = false
    void backend.run(call as never).then(() => { answered = true }, () => { answered = true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(receive).not.toHaveBeenCalled()
    expect(answered).toBe(false)
    waiter.stop()
  })
})
describe('node results', () => {
  it('a node\'s result is its Ticket\'s summary verbatim, and a node with a schema parses it from one code fence at most', async () => {
    const { host: h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await h.report('a1', '  DONE\n\nThe file holds alpha t.  '); await h.report('a2', 'DONE')
    await h.report('b1', `\`\`\`json\n${B1}\n\`\`\``)
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { ...RESULT, a1: '  DONE\n\nThe file holds alpha t.  ' } })
  })
  it('a node whose worker exited 0 without a report returns null, journaled, and a resume replays the null', async () => {
    const { host: h1, directory } = start()
    await h1.started
    const { run_id: run } = h1.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await h1.report('a1', noAnswerSummary('fl-node-a1-a1'))
    await until(() => lines(h1, run).some(line => line.type === 'failed'))
    expect(lines(h1, run).find(line => line.type === 'failed')).toMatchObject({ error: 'no text output' })
    expect(h1.runs.status(run)[0]!.nodes.find(node => node.label === 'a1')).toMatchObject({ state: 'null', ticket_id: expect.any(String) })
    await running(h1, 'a2')
    await h1.stop()
    const { host: h2 } = start(directory)
    await until(() => h2.receive.mock.calls.length === 1)
    expect(h2.received()).toEqual([['a2', 'duplicate']])
    await h2.report('a2', 'DONE')
    await h2.report('b1', noAnswerSummary('fl-node-b1-a1'))
    await until(() => h2.run(run)?.state !== 'running')
    expect(h2.run(run)).toMatchObject({ state: 'completed', result: { a1: null, a2: 'DONE', b1: null } })
    expect(lines(h2, run).filter(line => line.type === 'failed').map(line => line.error)).toEqual(['no text output', 'no structured output'])
    expect(h2.received().map(([label]) => label)).toEqual(['a2', 'b1'])
  })
  it('a node with a schema whose reply is no JSON value returns null, journaled, with no second Trigger', async () => {
    const { host: h, directory } = start()
    const run = await firstWave(h, directory)
    await h.report('b1', 'Both files say alpha and beta.')
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { a1: 'DONE', a2: 'DONE', b1: null } })
    expect(lines(h, run).find(line => line.type === 'failed')).toMatchObject({ error: 'no structured output' })
    expect(h.received()).toHaveLength(3)
  })
})
