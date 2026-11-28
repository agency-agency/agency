// The workflow Source's hold and resume between nodes (S1). A run on hold lets the nodes already running finish, with their
// results journaled, and starts no node, neither one its script asks for next nor one whose admission had not yet run; other
// runs go on; it stays held across a restart; a resume goes on from the journal, and no node that finished runs twice. The
// run's state stays `running` throughout, so its Tickets keep their mandate; a run that ends is no longer on hold.
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { parseJournal } from '@factory-floor/workflow'
import { newDirectory } from '../fixture.ts'
import { FIXTURE, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

let directories: string[] = [], hosts: WorkflowHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop().catch(() => {})
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
function start(directory = newDirectory()) {
  if (!directories.includes(directory)) directories.push(directory)
  const host = workflowHost(directory)
  hosts.push(host)
  return { h: host, directory }
}
async function restart(h: WorkflowHost, directory: string) {
  hosts.splice(hosts.indexOf(h), 1)
  await h.stop()
  return start(directory).h
}
/** The labels of the nodes whose Trigger the Source has received, once each. */
const labels = (h: WorkflowHost): string[] => h.received().map(([label]) => String(label)).sort()
/** Lets the Source and the effect queue run for `ms`, so a node that was going to start has. */
const quiet = async (h: WorkflowHost, ms = 100): Promise<void> => {
  for (const end = Date.now() + ms; Date.now() < end;) { await h.settle(); await new Promise(resolve => setTimeout(resolve, 20)) }
}
/** Longer than the `node-admit` effect's retry delay (1 s), so an admission that was going to run has run. */
const ADMIT_RETRY_MS = 1500
const states = (h: WorkflowHost, run: string) => h.runs.status(run)[0]!.nodes.map(node => node.state)

describe('workflow Source: hold and resume between nodes', () => {
  it('lets the running nodes finish and starts none; a resume starts the next node once, and each node runs once', async () => {
    const { h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'h' } })
    await until(async () => { await h.settle(); return h.ticketOf('a1') !== undefined && h.ticketOf('a2') !== undefined })

    const held = h.runs.hold(run, 'the person', 'review the first wave')
    expect(held.state).toBe('running')
    expect(held.hold).toMatchObject({ by: 'the person', reason: 'review the first wave' })
    expect(held.hold!.after).toBeDefined()
    // The hold withdraws nothing: both Tickets are still open with their mandate.
    expect(h.store.tickets.open()).toHaveLength(2)

    // The running nodes finish, and their results are journaled.
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await until(() => h.runs.status(run)[0]!.nodes.filter(node => node.state === 'done').length === 2)
    await quiet(h)
    expect(labels(h)).toEqual(['a1', 'a2'])
    const status = h.runs.status(run)[0]!
    expect(status).toMatchObject({ state: 'running', hold: { by: 'the person' } })
    expect(status.nodes.map(node => node.state)).toEqual(['done', 'done', 'waiting'])
    expect(h.store.tickets.list()).toHaveLength(2)
    expect(h.board.all.workflow?.detail).toMatch(/^1 runs under way \(1 on hold\), /)

    // Holding again keeps the first hold.
    expect(h.runs.hold(run, 'someone else').hold).toEqual(held.hold)

    const resumedAt = new Date().toISOString()
    const resumed = h.runs.resume(run)
    expect(resumed.hold).toBeUndefined()
    await h.report('b1', '{"a1": "alpha h", "a2": "beta h"}')
    // The node that waited out the hold was raised at the resume, not when the script first asked for it.
    const b1 = h.runs.status(run)[0]!.nodes.find(node => node.label === 'b1')!
    expect(h.store.triggers.get(b1.trigger_id!)!.at >= resumedAt).toBe(true)
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { a1: 'DONE', a2: 'DONE', b1: { a1: 'alpha h', a2: 'beta h' } } })
    expect(h.run(run)!.hold).toBeUndefined()
    expect(labels(h)).toEqual(['a1', 'a2', 'b1'])
    expect(h.store.tickets.list()).toHaveLength(3)
    expect(parseJournal(h.journal(run)).skippedLines).toBe(0)
  })

  it('stays held across a restart with one node done and none running; a resume then runs each node once', async () => {
    const { h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'r' } })
    await until(async () => { await h.settle(); return h.ticketOf('a1') !== undefined && h.ticketOf('a2') !== undefined })
    h.runs.hold(run)
    await h.report('a1', 'DONE')
    await h.report('a2', 'DONE')
    await until(() => h.runs.status(run)[0]!.nodes.filter(node => node.state === 'done').length === 2)
    await quiet(h)
    const before = h.store.tickets.list().map(ticket => ticket.id).sort()

    const second = await restart(h, directory)
    await second.started
    await until(() => second.journal(run).includes('"type":"resumed"'))
    await quiet(second)
    const status = second.runs.status(run)[0]!
    expect(status).toMatchObject({ state: 'running', hold: { by: 'the person' } })
    expect(status.nodes.map(node => node.state)).toEqual(['done', 'done', 'waiting'])
    expect(second.store.tickets.open()).toEqual([])
    expect(second.store.tickets.list().map(ticket => ticket.id).sort()).toEqual(before)
    // Nothing was raised again: the first host's two nodes are answered from the journal and the third is held.
    expect(labels(second)).toEqual([])

    second.runs.resume(run)
    await second.report('b1', '{"a1": "alpha r", "a2": "beta r"}')
    await until(() => second.run(run)?.state !== 'running')
    expect(second.run(run)!.state).toBe('completed')
    expect(labels(second)).toEqual(['b1'])
    expect(second.store.tickets.list()).toHaveLength(3)
  })

  it('keeps a node that was running at a held restart: its Ticket is reused and finishes, and the next node still waits', async () => {
    const { h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'k' } })
    await h.report('a1', 'DONE')
    await until(async () => { await h.settle(); return h.ticketOf('a2') !== undefined })
    h.runs.hold(run)
    const second = await restart(h, directory)
    await second.started
    await until(() => second.journal(run).includes('"type":"resumed"'))
    await second.report('a2', 'DONE')
    await until(() => second.runs.status(run)[0]!.nodes.filter(node => node.state === 'done').length === 2)
    await quiet(second)
    expect(second.runs.status(run)[0]!.nodes.map(node => node.state)).toEqual(['done', 'done', 'waiting'])
    expect(second.runs.status(run)[0]!.hold).toBeDefined()
    expect(second.store.tickets.list()).toHaveLength(2)
    second.runs.resume(run)
    await second.report('b1', '{"a1": "alpha k", "a2": "beta k"}')
    await until(() => second.run(run)?.state !== 'running')
    expect(second.run(run)!.state).toBe('completed')
    expect(second.store.tickets.list()).toHaveLength(3)
  })

  it('starts no node whose Trigger came before the hold and was not yet admitted; the resume admits each once', async () => {
    const { h, directory } = start()
    await h.started
    // a1 and a2 are raised, and their admission waits, as a `node-admit` that cannot decide yet does.
    const release = h.blockAdmission()
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'w' } })
    await until(() => labels(h).length === 2)
    h.runs.hold(run)
    // Their admission could run now, at its next try; the hold keeps it waiting, try after try.
    release()
    await quiet(h, ADMIT_RETRY_MS)
    expect(h.store.tickets.list()).toEqual([])
    expect(states(h, run)).toEqual(['offered', 'offered'])

    h.runs.resume(run)
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await h.report('b1', '{"a1": "alpha w", "a2": "beta w"}')
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)!.state).toBe('completed')
    expect(labels(h)).toEqual(['a1', 'a2', 'b1'])
    expect(h.store.tickets.list()).toHaveLength(3)
  })

  it('holds its own run only: another run starts its nodes while the held run\'s next node waits', async () => {
    const { h, directory } = start()
    await h.started
    const working = (run: string) => h.runs.status(run)[0]!.nodes.filter(node => node.state === 'ticket').map(node => node.ticket_id!)
    /** Ends every working node Ticket of `run` with a ready report, once a slot runs it. */
    const finish = async (run: string) => {
      const tickets = working(run)
      await until(async () => { await h.settle(); return tickets.every(id => h.running().includes(id)) })
      for (const id of tickets) h.engine.report(id, { state: 'ready', summary: 'DONE' })
    }
    const { run_id: held } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'held' } })
    await until(async () => { await h.settle(); return working(held).length === 2 })
    h.runs.hold(held)
    const { run_id: other } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'other' } })
    await until(async () => { await h.settle(); return working(other).length === 2 })

    await finish(held); await finish(other)
    // The other run goes on to its third node; the held run's third node waits for the resume.
    await until(async () => { await h.settle(); return working(other).length === 1 })
    await quiet(h)
    expect(states(h, held)).toEqual(['done', 'done', 'waiting'])
    expect(states(h, other)).toEqual(['done', 'done', 'ticket'])
  })

  it('a held run whose last node finishes completes, and is no longer on hold', async () => {
    const { h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'e' } })
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await until(async () => { await h.settle(); return h.ticketOf('b1') !== undefined })
    h.runs.hold(run)
    await h.report('b1', '{"a1": "alpha e", "a2": "beta e"}')
    await until(() => h.run(run)?.state !== 'running')
    expect(h.run(run)).toMatchObject({ state: 'completed', result: { b1: { a1: 'alpha e', a2: 'beta e' } } })
    expect(h.run(run)!.hold).toBeUndefined()
    expect(h.runs.status(run)[0]!.hold).toBeUndefined()
    await quiet(h)
    expect(h.board.all.workflow?.detail).toMatch(/^0 runs under way, /)
  })

  it('answers a run that is not held, or has ended, as it is; an unknown run is refused; abort ends a held run', async () => {
    const { h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'a' } })
    expect(h.runs.resume(run).hold).toBeUndefined()
    expect(() => h.runs.hold('wf-none')).toThrow(/Unknown workflow run/)
    expect(() => h.runs.resume('wf-none')).toThrow(/Unknown workflow run/)
    expect(h.runs.hold(run).hold).toMatchObject({ by: 'the person' })
    // An abort ends the run, and a run that ended is no longer on hold.
    const aborted = h.runs.abort(run)
    expect(aborted.state).toBe('failed')
    expect(aborted.hold).toBeUndefined()
    // A run that ended takes no new hold and no resume: both answer its status.
    const record = h.run(run)!
    expect(record.hold).toBeUndefined()
    expect(h.runs.resume(run).state).toBe('failed')
    expect(h.runs.hold(run).state).toBe('failed')
    expect(h.run(run)).toEqual(record)
  })

  it('offers hold and resume as the kind\'s tools, which a person\'s verbs call', async () => {
    const { h, directory } = start()
    await h.started
    const tools = h.sources.kind('workflow')!.tools!
    const signal = new AbortController().signal
    const tool = (name: string) => tools.find(item => item.name === name)!
    const { run_id } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    const held = await tool('orchestrator_workflow_hold').execute(tool('orchestrator_workflow_hold').schema.parse({ run_id, by: 'the person', reason: 'later' }), signal) as { run: { hold: unknown } }
    expect(held.run.hold).toMatchObject({ by: 'the person', reason: 'later' })
    const resumed = await tool('orchestrator_workflow_resume').execute(tool('orchestrator_workflow_resume').schema.parse({ run_id }), signal) as { run: { hold?: unknown } }
    expect(resumed.run.hold).toBeUndefined()
  })
})
