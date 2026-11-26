// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/workflow-window.spec.ts
// Changed: no seeded workflow settings, the run's admission accepts each node; a held node is a person's hold, and a node whose `node-admit` effect waits stands for one no brain answered; W2b and W2e dropped (see the end).
// The window of a workflow run on the floor fixture: other work fits between a run's nodes on one slot, a node goes from its
// Trigger to its Ticket with no card and no other wake, and a node that waits reads as held or as offered too long.
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Trigger } from '@factory-floor/core'
import type { SourceKind } from '../../src/sources/kind.ts'
import { newDirectory } from '../fixture.ts'
import { FIXTURE, neverStopped, running, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

const B1 = '{"a1": "alpha t", "a2": "beta t"}'
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
/** Another Source kind, whose senderless Triggers the gate admits through its own admission row. */
const otherKind: SourceKind = { kind: 'other', title: { zh: '其他', en: 'Other' }, description: { zh: '其他工作', en: 'Other work' },
  schema: z.object({}).strict(), fields: [], health: ['other'], scope: () => ({ listened: true, observed: true, row: 'other' }) }
const otherWork = (text: string): Trigger => ({ id: 'other:u', source: 'other', threads: [{ source: 'other', id: 'u' }],
  actor: { source: 'other', id: '' }, human: false, at: new Date().toISOString(), text, meta: { label: 'u' } })
/** Settings that let the test brain accept the other kind's senderless work as an inferred candidate, under one rule. */
const OTHER_WORK = { eval: { mode: 'auto' }, policy: { rules: [{ id: 'other-work', name: 'Other work', enabled: true, instruction: 'Other work proceeds.' }],
  sources: { other: { allowed: [], admission: { other: { unlistedUnaddressed: 'inferred' } } } } } }

let directories: string[] = [], hosts: WorkflowHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop().catch(() => {})
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
function start(options?: Parameters<typeof workflowHost>[1]) {
  const directory = newDirectory()
  directories.push(directory)
  const host = workflowHost(directory, options)
  hosts.push(host)
  return { h: host, directory }
}
async function finishRun(h: WorkflowHost, run: string) {
  await h.report('b1', B1)
  await until(() => h.run(run)?.state !== 'running')
}
const launched = (h: WorkflowHost) => h.launches.map(ticket => h.label(h.store.tickets.get(ticket)!.origin.triggerId))

describe('the window of a workflow run', () => {
  it('W1 hold-and-insert with one worker slot: a1 < U < a2, a1 never stopped', async () => {
    // U is unrelated work from another Source kind, which the test brain accepts while a person holds a2.
    const { h, directory } = start({ slots: 1, settings: OTHER_WORK })
    h.sources.register(otherKind)
    await h.started
    const held = h.holdOn('a2')
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    const a2 = await held
    await running(h, 'a1')
    expect(h.receive(otherWork('Other work that should go first.'))).toBe('stored')
    await until(() => h.offered().length === 1)
    h.accept('other:u', { rules: ['other-work'] })
    await h.report('a1', 'DONE')
    h.requeue(a2)
    await h.settle()
    await h.report('u', 'done')
    await h.report('a2', 'DONE')
    await finishRun(h, run)
    expect(launched(h)).toEqual(['a1', 'u', 'a2', 'b1'])
    expect(h.store.tickets.list().find(ticket => ticket.origin.triggerId === 'other:u')?.ended?.outcome).toBe('completed')
    expect(h.run(run)?.state).toBe('completed')
    neverStopped(h)
  })
  it('W2 default path: each node is admitted by its run on its first Eval, with no card and no other wake', async () => {
    const { h, directory } = start()
    await h.started
    const reevaluate = vi.spyOn(h.engine, 'reevaluate')
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await finishRun(h, run)
    expect(h.run(run)?.state).toBe('completed')
    expect(h.candidates).toHaveLength(0)
    expect(h.store.tickets.list()).toHaveLength(3)
    // One Decision per node: its run's accept.
    for (const ticket of h.store.tickets.list()) {
      const thread = h.store.triggers.get(ticket.origin.triggerId)!.threads[0]!
      expect(h.store.decisions.byThread(`${thread.source}:${thread.id}`).map(decision => decision.kind)).toEqual(['accept'])
    }
    expect(reevaluate).not.toHaveBeenCalled()
    expect(launched(h)).toEqual(['a1', 'a2', 'b1'])
  })
  it('status says waiting before a node\'s Trigger reaches the Engine and offered while it is queued for an Eval', async () => {
    const { h, directory } = start()
    await h.started
    // a1 is on its way to the Engine and never arrives; a2 arrives, and no Eval has started for it yet.
    h.receive.mockImplementation(trigger => trigger.meta.label === 'a1' ? new Promise<never>(() => {}) as never : h.engine.receive(trigger))
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await until(() => h.receive.mock.calls.length === 2)
    const nodes = h.runs.status(run)[0]!.nodes
    expect(nodes.map(node => [node.label, node.state])).toEqual([['a1', 'waiting'], ['a2', 'offered']])
    expect(nodes[0]).not.toHaveProperty('trigger_id')
    expect(h.store.threads.get(`workflow:${String(h.store.triggers.get(nodes[1]!.trigger_id!)!.threads[0]!.id)}`)?.evaluating).toBeUndefined()
  })
  it('W2c a held node and one whose admission waits read apart in status, health and log, and both still wait', async () => {
    // The threshold reads the wall clock, and the Engine's clock starts two hours behind it, so each Eval is two hours old at once.
    const clock = Date.now() - 2 * 3600_000
    const { h, directory } = start({ now: () => new Date(clock).toISOString(), config: { offeredWarnSeconds: { get: () => 3600 } } })
    await h.started
    const release = h.blockAdmission(node => node === 'a1')
    const held = h.holdOn('a2')
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    const a2 = await held
    const since = new Date(clock).toISOString()
    const node = (label: string) => h.runs.status(run)[0]!.nodes.find(item => item.label === label)!
    await until(() => node('a1').state === 'offered')
    const a1 = node('a1').trigger_id!
    // The fixture holds as a person does, so the core records that beside the reason given.
    expect(node('a2')).toMatchObject({ state: 'held', trigger_id: a2, reason: expect.stringContaining('hold: a2 waits') })
    expect(node('a1')).toMatchObject({ state: 'offered', trigger_id: a1, offered_since: since })
    // The waiting nodes' poll tells the Source's health and the log which waits on a decision and which on its admission.
    await until(() => h.board.all.workflow?.detail === '1 runs under way, 2 nodes waiting for their tickets: 1 held, 1 offered for more than 1 h')
    expect(h.board.all.workflow?.state).toBe('ready')
    await sleep(30)
    expect(h.logger.warn.mock.calls).toEqual([[expect.stringMatching(/^workflow: run %s: node %s has been offered since %s/), run, 'a1', since, '1 h', a1]])
    expect(h.logger.info.mock.calls).toEqual([[expect.stringMatching(/^workflow: run %s: node %s is held/), run, 'a2',
      expect.stringContaining('hold: a2 waits'), a2]])
    // Neither is a failure, and neither reached the brain.
    expect(h.journal(run)).not.toContain('"type":"failed"')
    expect(h.candidates).toEqual([])
    // The person requeues a2, which its run admits at once; a1 still waits for its admission.
    h.requeue(a2)
    await until(async () => { await h.settle(); return node('a2').state === 'ticket' })
    await until(() => h.board.all.workflow?.detail === '1 runs under way, 2 nodes waiting for their tickets: 1 offered for more than 1 h')
    // a1's admission runs at last, at its next try, which a pass kicks: it leaves the count, and nothing is told again.
    release()
    await until(async () => { await h.settle(); return node('a1').state === 'ticket' })
    await until(() => h.board.all.workflow?.detail === '1 runs under way, 2 nodes waiting for their tickets')
    expect(h.logger.warn).toHaveBeenCalledTimes(1)
    expect(node('a1').offered_since).toBeUndefined()
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await finishRun(h, run)
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { a1: 'DONE', a2: 'DONE' } })
  })
  it('W2d a node whose admission waits gives offered_since, and past the threshold the log warns once and the health counts it', async () => {
    let clock = Date.now() - 2 * 3600_000, threshold = 3 * 3600
    const { h, directory } = start({ now: () => new Date(clock).toISOString(), config: { offeredWarnSeconds: { get: () => threshold } } })
    await h.started
    const release = h.blockAdmission()
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await until(() => h.received().length === 2)
    const since = new Date(clock).toISOString()
    const node = (label: string) => h.runs.status(run)[0]!.nodes.find(item => item.label === label)!
    const [a1, a2] = [node('a1').trigger_id!, node('a2').trigger_id!]
    expect(node('a1')).toMatchObject({ state: 'offered', offered_since: since })
    // No candidate reaches the brain, so no deadline passes and nothing expires, however long it waits.
    clock += 3 * 121_000
    h.engine.evaluateDue()
    expect(node('a1')).toMatchObject({ state: 'offered', offered_since: since })
    // Under the threshold the polls tell nothing.
    await sleep(30)
    expect(h.logger.warn).not.toHaveBeenCalled()
    expect(String(h.board.all.workflow?.detail)).not.toContain('offered for more than')
    // The threshold applies at the next poll, without a restart.
    threshold = 3600
    await until(() => String(h.board.all.workflow?.detail).includes('offered for more than'))
    expect(h.board.all.workflow).toMatchObject({ state: 'ready', detail: '1 runs under way, 2 nodes waiting for their tickets: 2 offered for more than 1 h' })
    await sleep(30)
    expect(h.logger.warn.mock.calls).toHaveLength(2)
    expect(h.logger.warn.mock.calls).toEqual(expect.arrayContaining([[expect.stringContaining('offered since'), run, 'a1', since, '1 h', a1],
      [expect.stringContaining('offered since'), run, 'a2', since, '1 h', a2]]))
    // Nothing expires, fails or reaches the brain: both wait for their run's admission, and no Decision is recorded.
    expect(h.journal(run)).not.toContain('"type":"failed"')
    expect(h.candidates).toEqual([])
    for (const trigger of [a1, a2]) expect(h.context.triggers.decision(trigger)).toBeUndefined()
    // Admitted at last, at their next try, which a pass kicks: both leave the count, and nothing is told again.
    release()
    await until(async () => { await h.settle(); return h.board.all.workflow?.detail === '1 runs under way, 2 nodes waiting for their tickets' })
    expect(h.logger.warn).toHaveBeenCalledTimes(2)
    expect(node('a2').offered_since).toBeUndefined()
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await finishRun(h, run)
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { a1: 'DONE', a2: 'DONE' } })
  })
})
// Dropped: 'W2b no answer: an unavailable node waits, never null, and proceeds when requeued': a node's candidate never reaches
//   the brain (the `node-admit` effect decides it), so its Eval is never delivered and never times out to unavailable.
// Dropped: 'W2e an unavailable node raises no other attempt: with maxAttempts 3 its one Trigger is offered three times, then no
//   more': the same; a node that waits for its admission is W2c and W2d.
// Dropped from W2c: 'held again after a requeue that no poll saw is a new Decision': it needs a second person's hold of a node
//   its run admits at once on the requeue.
// Dropped from W2d: 'a candidate that reached the main Session is being assessed': a node's candidate is never delivered.
