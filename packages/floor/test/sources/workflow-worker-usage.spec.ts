// A node's tokens reach its run's budget (N4): once a node's Ticket ends, the workflow Source asks the `workerUsage` hook (the
// `floor/worker-usage` listeners) for each of its workers, by the view of the hc binding, and the TicketBackend puts the sum on
// the node's outcome, which the interpreter charges. On the floor fixture: the stand-in executor launches node Tickets, the
// spec writes each worker's hc binding as the hc executor does, and the hook reads a stand-in transcript (a JSON usage).
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { latestAssignment } from '@factory-floor/core'
import { KV, type HcBinding, type TokenUsage } from '@factory-floor/store'
import type { WorkerView } from '../../src/runtime-types.ts'
import { newDirectory } from '../fixture.ts'
import { running, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

const hosts: WorkflowHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.stop().catch(() => {})
  for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** Two nodes in a row; the second is refused once the first spent the budget. */
const TWO = `export const meta = { name: 'spend', description: 'two nodes under a budget' }
const one = await agent('one', { label: 'one' })
let two = null, refused = 'none'
try { two = await agent('two', { label: 'two' }) } catch (e) { refused = /budget/i.test(String(e && e.message)) ? 'budget' : String(e && e.message) }
return { one, two, refused, spent: budget.spent(), remaining: budget.remaining() }`

/** A stand-in harness reader: the transcript is one JSON usage; a missing file is unknown. */
const reads = (view: WorkerView): Promise<TokenUsage | undefined> => {
  if (!view.transcriptPath) return Promise.resolve(undefined)
  try { return Promise.resolve(JSON.parse(readFileSync(view.transcriptPath, 'utf8')) as TokenUsage) } catch { return Promise.resolve(undefined) }
}

function start(options: Parameters<typeof workflowHost>[1] = {}) {
  const directory = newDirectory(); directories.push(directory)
  const workerUsage = vi.fn(options.workerUsage ?? reads)
  const h = workflowHost(directory, { ...options, workerUsage }); hosts.push(h)
  const script = join(directory, 'spend.workflow.js')
  writeFileSync(script, TWO)
  return { h, script, directory, workerUsage }
}

/** Writes the hc binding of the running node `node`'s worker, as the hc executor does once its terminal runs. */
function bind(h: WorkflowHost, node: string, directory: string, usage?: TokenUsage, state: HcBinding['state'] = 'running'): { assignment: string; transcript: string } {
  const ticket = h.ticketOf(node)!
  const assignment = latestAssignment(ticket)!.id
  const transcript = join(directory, `${node}.jsonl`)
  if (usage) writeFileSync(transcript, JSON.stringify(usage))
  h.store.set(KV.hc.binding(assignment), {
    executor: 'hc', core: 'core-1', address: 't1', name: `fl-${node}-a1`, ticket: ticket.id, recipe: 'claude-haiku', harness: 'claude',
    cwd: directory, frozen: { argv: ['claude'], env: [] }, state, launchedAt: new Date().toISOString(), inputIds: [],
    sessionId: '11111111-2222-4333-8444-555555555555', transcriptPath: transcript,
  })
  return { assignment, transcript }
}
const ended = (h: WorkflowHost, assignment: string) => {
  h.store.set(KV.hc.binding(assignment), { ...h.store.get(KV.hc.binding(assignment))!, state: 'ended', ended: { at: new Date().toISOString(), verdict: 'stopped' } })
}

describe('a node\'s tokens on its run\'s budget', () => {
  it('a budgeted run refuses its second node once the first node\'s worker spent the budget', async () => {
    const { h, script, directory, workerUsage } = start(); await h.started
    const started = h.runs.startRun({ script, cwd: directory, budget: 300 })
    await running(h, 'one')
    const whole = { inputTokens: 8, outputTokens: 404, cacheReadTokens: 167222, cacheWriteTokens: 18581 }
    const { assignment } = bind(h, 'one', directory, whole, 'ended')
    await h.report('one', 'first answer')
    await until(() => h.run(started.run_id)?.state === 'completed')
    expect(h.run(started.run_id)?.result).toEqual({ one: 'first answer', two: null, refused: 'budget', spent: 404, remaining: 0 })
    // The ended worker's usage is final: its binding keeps it, and the run's status counts the node as measured.
    expect(h.store.get(KV.hc.binding(assignment))?.usage).toEqual(whole)
    expect(h.runs.status(started.run_id)[0]?.usage).toEqual({ total: whole, measured_nodes: 1, unmeasured_nodes: 0 })
    // The second node never became a Trigger: the interpreter refused it at its admission.
    expect(h.received().map(([label]) => label)).toEqual(['one'])
    // The hook was asked once, with the worker's view of its binding.
    expect(workerUsage).toHaveBeenCalledTimes(1)
    expect(workerUsage.mock.calls[0]![0]).toMatchObject({ worker: 'fl-one-a1', harness: 'claude', state: 'ended', transcriptPath: join(directory, 'one.jsonl') })
    // The journal keeps the node's charge, so the trace shows it.
    expect(h.journal(started.run_id)).toContain('"tokens":404')
  })

  it('a run whose node spent less than the budget runs both nodes, and spends what both reported', async () => {
    const { h, script, directory } = start(); await h.started
    const started = h.runs.startRun({ script, cwd: directory, budget: 1000 })
    await running(h, 'one')
    bind(h, 'one', directory, { inputTokens: 4, outputTokens: 236 }, 'ended')
    await h.report('one', 'a')
    await running(h, 'two')
    bind(h, 'two', directory, { inputTokens: 2, outputTokens: 70 }, 'ended')
    await h.report('two', 'b')
    await until(() => h.run(started.run_id)?.state === 'completed')
    expect(h.run(started.run_id)?.result).toEqual({ one: 'a', two: 'b', refused: 'none', spent: 306, remaining: 694 })
  })

  it('waits for a worker still in the turn of its report, then reads the turn it finished writing', async () => {
    const { h, script, directory } = start({ config: { usageWaitSeconds: { get: () => 30 } } }); await h.started
    const started = h.runs.startRun({ script, cwd: directory, budget: 300 })
    await running(h, 'one')
    // At the report's instant the transcript holds 236 of the turn's output tokens (the recorded haiku turn, reader-claude's
    // usage.spec.ts); the worker ends, and the transcript holds all 404, a moment later.
    const { assignment, transcript } = bind(h, 'one', directory, { inputTokens: 4, outputTokens: 236 })
    await h.report('one', 'first answer')
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(h.run(started.run_id)?.state).toBe('running')
    writeFileSync(transcript, JSON.stringify({ inputTokens: 8, outputTokens: 404 }))
    ended(h, assignment)
    await until(() => h.run(started.run_id)?.state === 'completed')
    expect(h.run(started.run_id)?.result).toMatchObject({ refused: 'budget', spent: 404 })
  })

  it('reads at once with usageWaitSeconds 0, and charges what the transcript holds then', async () => {
    const { h, script, directory } = start(); await h.started
    const started = h.runs.startRun({ script, cwd: directory, budget: 300 })
    await running(h, 'one')
    const { assignment } = bind(h, 'one', directory, { inputTokens: 4, outputTokens: 236 })
    await h.report('one', 'a')
    await running(h, 'two')
    bind(h, 'two', directory, { inputTokens: 1, outputTokens: 1 })
    await h.report('two', 'b')
    await until(() => h.run(started.run_id)?.state === 'completed')
    expect(h.run(started.run_id)?.result).toMatchObject({ refused: 'none', spent: 237 })
    // A worker that had not ended keeps no usage on its binding: what was read is not final.
    expect(h.store.get(KV.hc.binding(assignment))?.usage).toBeUndefined()
  })

  it('charges a failed node\'s tokens too, and reads a Ticket that a failed report left open at once', async () => {
    const { h, script, directory } = start({ config: { usageWaitSeconds: { get: () => 30 } } }); await h.started
    const started = h.runs.startRun({ script, cwd: directory, budget: 300 })
    await running(h, 'one')
    bind(h, 'one', directory, { inputTokens: 3, outputTokens: 350 })
    const before = Date.now()
    await h.report('one', 'it broke', 'failed')
    await until(() => h.run(started.run_id)?.state === 'completed')
    expect(Date.now() - before).toBeLessThan(5000)
    expect(h.run(started.run_id)?.result).toMatchObject({ one: null, refused: 'budget', spent: 350 })
  })

  it('charges nothing when no listener knows the usage, a binding has no transcript, or the hook throws', async () => {
    for (const workerUsage of [() => Promise.resolve(undefined), () => Promise.reject(new Error('reader down'))]) {
      const { h, script, directory } = start({ workerUsage }); await h.started
      const started = h.runs.startRun({ script, cwd: directory, budget: 1 })
      await running(h, 'one')
      bind(h, 'one', directory, { inputTokens: 1, outputTokens: 999 }, 'ended')
      await h.report('one', 'a')
      await running(h, 'two')
      await h.report('two', 'b')
      await until(() => h.run(started.run_id)?.state === 'completed')
      expect(h.run(started.run_id)?.result).toEqual({ one: 'a', two: 'b', refused: 'none', spent: 0, remaining: 1 })
    }
    expect(hosts.at(-1)!.logger.warn).toHaveBeenCalledWith('workflow: the usage of worker %s is not known: %s', 'fl-one-a1', 'Error: reader down')
  })

  it('a run with no budget still carries its nodes\' tokens into the journal', async () => {
    const { h, script, directory } = start(); await h.started
    const started = h.runs.startRun({ script, cwd: directory })
    await running(h, 'one')
    bind(h, 'one', directory, { inputTokens: 1, outputTokens: 12 }, 'ended')
    await h.report('one', 'a')
    await running(h, 'two')
    await h.report('two', 'b')
    await until(() => h.run(started.run_id)?.state === 'completed')
    expect(h.run(started.run_id)?.result).toMatchObject({ refused: 'none', spent: 12 })
    expect(h.journal(started.run_id)).toContain('"tokens":12')
  })
})
