// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/workflow-zero-dispatch.spec.ts
// Changed: its first case (the Source's journal replays with zero dispatch) on the floor fixture; the other cases are new.
// The workflow Source on the floor fixture: a run's nodes become Tickets with no Eval of the brain, whatever `eval.mode`
// says; a resumed run reuses its node Tickets; `abort` ends a run and its open nodes; the journal replays with no dispatch.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseJournal, runWorkflow } from '@factory-floor/workflow'
import { newDirectory } from '../fixture.ts'
import { RUN_NODE_RULE } from '../../src/sources/workflow-admission.ts'
import { FIXTURE, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

let directories: string[] = [], hosts: WorkflowHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop().catch(() => {})
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
function start(directory = newDirectory(), options: Parameters<typeof workflowHost>[1] = {}) {
  if (!directories.includes(directory)) directories.push(directory)
  const host = workflowHost(directory, options)
  hosts.push(host)
  return { h: host, directory }
}
/** Stops `h` as a killed process would, and starts a second host on the same Store. */
async function restart(h: WorkflowHost, directory: string, options: Parameters<typeof workflowHost>[1] = {}) {
  hosts.splice(hosts.indexOf(h), 1)
  await h.stop()
  return start(directory, options).h
}

describe('workflow Source: nodes admitted by their run', () => {
  it('runs fixture-3 to completion with eval.mode at observe and no candidate for any node', async () => {
    const { h, directory } = start()
    expect(h.store.settings().eval.mode).toBe('observe')
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await h.report('b1', '{"a1": "alpha t", "a2": "beta t"}')
    await until(() => h.run(run)?.state !== 'running')

    expect(h.run(run)).toMatchObject({ state: 'completed', result: { a1: 'DONE', a2: 'DONE', b1: { a1: 'alpha t', a2: 'beta t' } } })
    expect(h.candidates).toEqual([])
    const tickets = h.store.tickets.list()
    expect(tickets).toHaveLength(3)
    for (const ticket of tickets) {
      expect(ticket.ended?.outcome).toBe('completed')
      expect(ticket.mandate.strength).toBe('inferred')
      expect(ticket.mandate.basis.rules).toEqual([RUN_NODE_RULE])
    }
    // Each node was decided by the run's admission, which records its reason, never by an assessment.
    const decisions = tickets.map(ticket => h.store.decisions.get(ticket.decisionId)!)
    expect(decisions.map(decision => decision.kind)).toEqual(['accept', 'accept', 'accept'])
    expect(decisions.every(decision => JSON.stringify(decision.reason).includes(run))).toBe(true)
    expect(h.journal(run)).not.toMatch(/"tokens":0/)
  })

  it('raises every call of a 20-wide parallel() as a node Trigger before any node ends: no count of the Source\'s holds one back', async () => {
    const { h, directory } = start()
    await h.started
    const script = join(directory, 'wide.workflow.js')
    writeFileSync(script, `export const meta = { name: 'wide', description: 'Twenty nodes at once' }
return (await parallel(Array.from({ length: 20 }, (_, i) => () => agent('node ' + i, { label: 'n' + i })))).length
`)
    const { run_id: run } = h.runs.startRun({ script, cwd: directory })
    await until(() => h.received().length === 20)
    expect(new Set(h.received().map(([label]) => label)).size).toBe(20)
    expect(h.run(run)?.state).toBe('running')
    expect(h.store.tickets.list().filter(ticket => ticket.ended)).toEqual([])
  })

  it('takes recipe as the default route of the nodes, and pair as its alias', async () => {
    const { h, directory } = start()
    await h.started
    const recipe = h.runs.startRun({ script: FIXTURE, cwd: directory, recipe: 'stand-in', args: { tag: 'r' } })
    const pair = h.runs.startRun({ script: FIXTURE, cwd: directory, pair: 'stand-in', args: { tag: 'p' } })
    expect(h.run(recipe.run_id)!.recipe).toBe('stand-in')
    expect(h.run(pair.run_id)!.recipe).toBe('stand-in')
    await until(async () => { await h.settle(); return h.store.tickets.open().length === 4 })
    for (const ticket of h.store.tickets.open()) expect(h.store.triggers.get(ticket.origin.triggerId)!.meta.recipe).toBe('stand-in')
  })

  it('resumes a run after a restart on the Tickets its nodes already have', async () => {
    const { h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'z' } })
    await h.report('a1', 'DONE')
    await until(async () => { await h.settle(); return h.ticketOf('a2') !== undefined })
    const a2 = h.ticketOf('a2')!.id
    const before = h.store.tickets.list().map(ticket => ticket.id).sort()

    const second = await restart(h, directory)
    await second.started
    await until(() => second.journal(run).includes('"type":"resumed"'))
    // a1 is answered from the journal and a2 waits on the Ticket it had: no Trigger or Ticket is added.
    expect(second.store.tickets.list().map(ticket => ticket.id).sort()).toEqual(before)
    expect(second.ticketOf('a2')!.id).toBe(a2)
    await second.report('a2', 'DONE')
    await second.report('b1', '{"a1": "alpha z", "a2": "beta z"}')
    await until(() => second.run(run)?.state !== 'running')
    expect(second.run(run)!.state).toBe('completed')
    expect(second.store.tickets.list()).toHaveLength(3)
    const lines = second.journal(run).trim().split('\n').map(line => JSON.parse(line) as { type: string })
    expect(lines.filter(line => line.type === 'launched')).toHaveLength(1)
    expect(lines.filter(line => line.type === 'resumed')).toHaveLength(1)
    expect(parseJournal(second.journal(run)).skippedLines).toBe(0)
  })

  it('aborts a run: its open node Tickets stop, the run fails with aborted, and no node starts again', async () => {
    const { h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 'x' } })
    await until(async () => { await h.settle(); return h.store.tickets.open().length === 2 })
    const open = h.store.tickets.open().map(ticket => ticket.id).sort()

    const status = h.runs.abort(run, 'a person changed their mind')
    expect(status.state).toBe('failed')
    // The nodes whose Tickets the abort stopped say so, not `ticket` (which reads as still working).
    expect(status.nodes.map(node => node.state)).toEqual(['stopped', 'stopped'])
    expect(h.run(run)).toMatchObject({ state: 'failed', error: 'aborted: a person changed their mind' })
    expect(h.stopTicket.mock.calls.map(([ticket]) => ticket).sort()).toEqual(open)
    for (const id of open) expect(h.store.tickets.get(id)!.ended?.outcome).toBe('stopped')
    expect(h.executor.stop).toHaveBeenCalledTimes(2)
    // Aborting again leaves it as it is; the journal took nothing after the abort.
    const journal = h.journal(run)
    expect(h.runs.abort(run).state).toBe('failed')
    await h.settle()
    expect(h.store.tickets.list()).toHaveLength(2)
    expect(h.journal(run)).toBe(journal)
    expect(() => h.runs.abort('wf-none')).toThrow(/Unknown workflow run/)
  })

  it('offers start, status, abort, hold, resume and trace as the kind\'s tools', async () => {
    const { h, directory } = start()
    await h.started
    const tools = h.sources.kind('workflow')!.tools!
    expect(tools.map(tool => tool.name)).toEqual(['orchestrator_workflow_start', 'orchestrator_workflow_status', 'orchestrator_workflow_abort',
      'orchestrator_workflow_hold', 'orchestrator_workflow_resume', 'orchestrator_workflow_trace'])
    const signal = new AbortController().signal
    const tool = (name: string) => tools.find(item => item.name === name)!
    const started = await tool('orchestrator_workflow_start').execute(tool('orchestrator_workflow_start').schema.parse({ script: FIXTURE, cwd: directory }), signal) as { run_id: string }
    const trace = await tool('orchestrator_workflow_trace').execute({ run_id: started.run_id }, signal) as { lines: { type: string }[] }
    expect(trace.lines[0]!.type).toBe('launched')
    const aborted = await tool('orchestrator_workflow_abort').execute({ run_id: started.run_id }, signal) as { run: { state: string } }
    expect(aborted.run.state).toBe('failed')
  })
})

describe('workflow Source: zero dispatch', () => {
  it('replays the journal of a run the Source drove with zero dispatch', async () => {
    const { h, directory } = start()
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag: 't' } })
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await h.report('b1', '{"a1": "alpha t", "a2": "beta t"}')
    await until(() => h.run(run)?.state !== 'running')
    const dispatched = vi.fn(async () => { throw new Error('dispatched') })
    const replayed = await runWorkflow(readFileSync(FIXTURE, 'utf8'), { backend: { name: 'refusing', run: dispatched }, args: { tag: 't' },
      resumeFrom: parseJournal(h.journal(run)), cacheIdentity: 'content' })
    expect(replayed.status).toBe('completed')
    expect(replayed.result).toEqual(h.run(run)!.result)
    expect(replayed.calls.map(call => call.state)).toEqual(['cached', 'cached', 'cached'])
    expect(dispatched).not.toHaveBeenCalled()
  })
})
