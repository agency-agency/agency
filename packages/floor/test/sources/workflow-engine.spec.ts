// The workflow Source on the floor's workflow contract (WK): its runs go through the `workflowEngine`, the Source as the
// engine's provider, and each run has a Cordis fiber whose disposal cancels it. A run started, disposed and resumed keeps
// its cid and its chain keys, because the evaluator is the vendored interpreter, unchanged.
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import type { Ticket } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { parseJournal, type JournalEvent } from '@factory-floor/workflow'
import { WorkflowEngine, type WorkflowAgentEndInfo, type WorkflowResultInfo } from '@factory-floor/workflow-engine'
import * as workflowPlugin from '../../src/sources/workflow.ts'
import { PARKED } from '../../src/sources/workflow-runs.ts'
import { KvJournal } from '../../src/sources/workflow-store.ts'
import type { WorkflowStart } from '../../src/sources/workflow-tools.ts'
import { floorHost, newDirectory, type FloorHost } from '../fixture.ts'
import { FIXTURE, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

let directories: string[] = [], floors: FloorHost[] = [], hosts: WorkflowHost[] = [], fibers: Fiber[] = []
afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
  for (const host of hosts.splice(0)) await host.stop().catch(() => {})
  for (const h of floors.splice(0)) await h.stop().catch(() => {})
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** What the engine told its listeners: each event's run id, and the agents and ends it reported. */
function watch(ctx: Context) {
  const seen = { starts: [] as string[], agentStarts: [] as string[], agentEnds: [] as WorkflowAgentEndInfo[], ends: [] as (WorkflowResultInfo & { id: string })[] }
  ctx.on('workflow/start', info => { seen.starts.push(info.id) })
  ctx.on('workflow/agent-start', (_info, agent) => { seen.agentStarts.push(agent.label) })
  ctx.on('workflow/agent-end', (_info, end) => { seen.agentEnds.push(end) })
  ctx.on('workflow/end', (info, end) => { seen.ends.push({ id: info.id, ...end }) })
  return seen
}

/** The `started` lines of a run's journal, as (label, key, cid). */
const started = (journal: string) => journal.trim().split('\n').map(line => JSON.parse(line) as JournalEvent)
  .flatMap(line => line.type === 'started' ? [{ label: line.label, key: line.key, cid: line.cid }] : [])

/**
 * The floor as the composition mounts the workflow Source: a Cordis context with the floor fixture as `orchestrator`, the
 * `workflowEngine` row, and the Source plugin, which `mount` plugs again (a remount, as a config change makes) and whose
 * fiber the spec disposes.
 */
function composed(directory = newDirectory()) {
  directories.push(directory)
  const h = floorHost(directory); floors.push(h)
  const ctx = new Context()
  fibers.push(ctx.plugin({ name: 'orchestrator-stand-in', apply: (child: Context) => { child.provide('orchestrator', h) } }), ctx.plugin(WorkflowEngine))
  const seen = watch(ctx)
  let source: Fiber | undefined
  const mount = async () => {
    fibers.push(source = ctx.plugin(workflowPlugin, { pollMs: 500 }))
    await source
    await until(() => h.sources.kind('workflow'))
  }
  const tool = (name: string) => h.sources.kind('workflow')!.tools!.find(item => item.name === name)!
  const signal = new AbortController().signal
  const startRun = async (request: WorkflowStart) => {
    const begin = tool('orchestrator_workflow_start')
    return await begin.execute(begin.schema.parse(request), signal) as { run_id: string }
  }
  const settle = async () => { await h.effects.idle(); h.launch() }
  const label = (trigger: string) => h.store.triggers.get(trigger)?.meta.label
  const ticketOf = (node: string): Ticket | undefined => h.store.tickets.list().find(item => label(item.origin.triggerId) === node && !item.ended)
  const running = (node: string) => until(async () => { await settle(); const ticket = ticketOf(node); return ticket && h.running().includes(ticket.id) })
  async function report(node: string, summary: string) { await running(node); return h.report(ticketOf(node)!.id, summary) }
  const context = h.context({ kind: 'workflow', health: ['workflow'] })
  return { h, ctx, directory, seen, mount, source: () => source!, startRun, report, running, ticketOf,
    run: (id: string) => h.store.get(KV.workflow.run(id)), journal: (run: string) => KvJournal.text(context, run) }
}

describe('workflow Source on the workflowEngine', () => {
  it('runs through the engine under its own wf- id: one agent-start and one agent-end per node, then workflow/end', async () => {
    const f = composed()
    await f.mount()
    const { run_id: run } = await f.startRun({ script: FIXTURE, cwd: f.directory, args: { tag: 'e' } })
    expect(run).toMatch(/^wf-/)
    expect(f.ctx.workflowEngine.runs().map(item => item.id)).toEqual([run])
    // A second engine start of the same run is the run already started.
    expect(f.ctx.workflowEngine.start({ id: run, script: '', meta: { name: 'x', description: 'x' }, parent: {} })).toBe(f.ctx.workflowEngine.runs()[0])
    await f.report('a1', 'DONE'); await f.report('a2', 'DONE')
    await f.report('b1', '{"a1": "alpha e", "a2": "beta e"}')
    await until(() => f.seen.ends.length === 1)

    expect(f.seen.starts).toEqual([run])
    expect([...f.seen.agentStarts].sort()).toEqual(['a1', 'a2', 'b1'])
    expect(f.seen.agentEnds.map(end => end.outcome)).toEqual(['ok', 'ok', 'ok'])
    expect(f.seen.ends).toEqual([{ id: run, stopReason: 'completed', agentsStarted: 3 }])
    expect(f.run(run)).toMatchObject({ state: 'completed' })
    // A settled run is detached from the engine.
    await until(() => f.ctx.workflowEngine.runs().length === 0)
  })

  it('refuses an engine start the Source did not make: the run settles as an error and nothing is driven', async () => {
    const f = composed()
    await f.mount()
    const result = await f.ctx.workflowEngine.start({ script: 'return 1', meta: { name: 'x', description: 'x' }, parent: {} }).result
    expect(result).toMatchObject({ stopReason: 'error', errorCode: 'INVALID_ARGUMENT' })
    expect(result.error).toMatch(/drives only the runs it started/)
    expect(f.h.sources.kind('workflow')!.tools).toBeDefined()
  })

  it('aborts by disposing the run\'s fiber: the engine run ends cancelled with the abort\'s error, its open agents cancelled', async () => {
    const f = composed()
    await f.mount()
    const { run_id: run } = await f.startRun({ script: FIXTURE, cwd: f.directory, args: { tag: 'x' } })
    await f.running('a1'); await f.running('a2')
    const abort = f.h.sources.kind('workflow')!.tools!.find(item => item.name === 'orchestrator_workflow_abort')!
    const aborted = await abort.execute({ run_id: run, reason: 'changed my mind' }, new AbortController().signal) as { run: { state: string } }
    expect(aborted.run.state).toBe('failed')
    await until(() => f.seen.ends.length === 1)
    expect(f.seen.ends).toEqual([{ id: run, stopReason: 'cancelled', error: 'aborted: changed my mind', errorCode: 'CANCELLED', agentsStarted: 2 }])
    expect(f.seen.agentEnds.map(end => [end.label, end.outcome]).sort()).toEqual([['a1', 'cancelled'], ['a2', 'cancelled']])
    await until(() => f.ctx.workflowEngine.runs().length === 0)
    expect(f.run(run)).toMatchObject({ state: 'failed', error: 'aborted: changed my mind' })
  })
})

describe('identity: a run started, disposed and resumed keeps its cid and chain keys', () => {
  /** The same fixture run, start to end with no interruption: the identity a resumed run must keep. */
  async function reference(tag: string) {
    const directory = newDirectory(); directories.push(directory)
    const h = workflowHost(directory); hosts.push(h)
    await h.started
    const { run_id: run } = h.runs.startRun({ script: FIXTURE, cwd: directory, args: { tag } })
    await h.report('a1', 'DONE'); await h.report('a2', 'DONE')
    await h.report('b1', `{"a1": "alpha ${tag}", "a2": "beta ${tag}"}`)
    await until(() => h.run(run)?.state !== 'running')
    return { result: h.run(run)!.result, started: started(h.journal(run)) }
  }

  it('disposing the Source\'s fiber parks the run as it is; the next mount resumes it with every cid and key unchanged', async () => {
    const ref = await reference('k')
    expect(ref.started.map(line => line.label)).toEqual(['a1', 'a2', 'b1'])
    // Both identities are on every line: the chain key and the content id (the mode the floor runs with).
    for (const line of ref.started) expect(line).toEqual({ label: line.label, key: expect.stringMatching(/^v\d+:[0-9a-f]{16,}/), cid: expect.stringMatching(/^c1:[0-9a-f]{16,}#\d+$/) })

    const f = composed()
    await f.mount()
    const { run_id: run } = await f.startRun({ script: FIXTURE, cwd: f.directory, args: { tag: 'k' } })
    await f.report('a1', 'DONE')
    await f.running('a2')
    const a2 = f.ticketOf('a2')!.id
    const before = f.journal(run)

    // Disposing the Source's fiber (as disposing the floor does) disposes the run's fiber: the engine run ends cancelled.
    await f.source().dispose()
    await until(() => f.seen.ends.length === 1)
    expect(f.seen.ends[0]).toEqual({ id: run, stopReason: 'cancelled', error: PARKED, errorCode: 'CANCELLED', agentsStarted: 2 })
    expect(f.seen.agentEnds.map(end => [end.label, end.outcome])).toEqual([['a1', 'ok'], ['a2', 'cancelled']])
    // The run is parked, not ended: its record still runs and its journal took nothing.
    expect(f.run(run)).toMatchObject({ state: 'running' })
    expect(f.journal(run)).toBe(before)
    expect(f.ctx.workflowEngine.runs()).toEqual([])

    // The next mount resumes it under the same id, on the Ticket a2 already has; a1 is answered from the journal.
    await f.mount()
    await until(() => f.seen.starts.length === 2)
    expect(f.seen.starts).toEqual([run, run])
    await until(() => f.journal(run).includes('"type":"resumed"'))
    expect(f.ticketOf('a2')!.id).toBe(a2)
    await f.report('a2', 'DONE')
    await f.report('b1', '{"a1": "alpha k", "a2": "beta k"}')
    await until(() => f.run(run)?.state !== 'running')

    expect(f.run(run)).toMatchObject({ state: 'completed', result: ref.result })
    expect(f.seen.ends[1]).toEqual({ id: run, stopReason: 'completed', agentsStarted: 2 })
    const lines = f.journal(run)
    expect(parseJournal(lines).skippedLines).toBe(0)
    const kinds = lines.trim().split('\n').map(line => (JSON.parse(line) as JournalEvent).type)
    expect(kinds.filter(kind => kind === 'launched')).toHaveLength(1)
    expect(kinds.filter(kind => kind === 'resumed')).toHaveLength(1)
    // Every started line, the one a2 wrote before the disposal and the one it wrote again on the resume, names the cid and
    // the chain key the uninterrupted run gave that node.
    const resumed = started(lines)
    expect(resumed.map(line => line.label)).toEqual(['a1', 'a2', 'a2', 'b1'])
    for (const line of resumed) expect(line).toEqual(ref.started.find(item => item.label === line.label))
    expect(f.h.store.tickets.list()).toHaveLength(3)
  })
})
