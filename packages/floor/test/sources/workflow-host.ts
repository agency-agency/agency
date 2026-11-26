// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/fixtures/workflow.ts
// Changed: built on the floor fixture (`floorHost`); no seeded settings, as the run admits its nodes; `report` and `settle` drive the node-admit effect and the stand-in executor; a person's hold and a waiting admission stand in for the brain's hold and an unanswered Eval (Z12); the runs go through a `workflowEngine` on a Cordis context, the Source as its provider (WK).
/**
 * The workflow Source on the floor fixture: a real Store and Engine, the run's nodes admitted by the `node-admit` effect with
 * no Eval of the brain, and a stand-in executor that launches node Tickets on a number of slots and that the test ends by
 * reporting. A second host on the same directory is a restart. The runs live under the host's own Cordis context, whose
 * `workflowEngine` has the Source as its provider, as the Source plugin's context has in the composition.
 */
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { WorkflowEngine } from '@factory-floor/workflow-engine'
import type { Ticket } from '@factory-floor/core'
import { KV, Later } from '@factory-floor/store'
import { workflowKind } from '../../src/sources/workflow.ts'
import { namesRunNodeRule } from '../../src/sources/workflow-admission.ts'
import { WorkflowRuns, type RunsConfig, type RunsHooks } from '../../src/sources/workflow-runs.ts'
import { KvJournal } from '../../src/sources/workflow-store.ts'
import { floorHost } from '../fixture.ts'

/** The three-node fixture script the interpreter's own specs use. */
export const FIXTURE = join(import.meta.dirname, '..', '..', '..', 'workflow', 'test', 'fixtures', 'fixture-3.workflow.js')

/** Waits until `check` holds, at most 3 s. */
export const until = (check: () => unknown) => vi.waitFor(async () => { if (!await check()) throw new Error('not yet') }, { timeout: 3000, interval: 5 })

/**
 * One process's worth of the workflow Source on the Store in `directory`. `config` replaces the Source's machine settings,
 * polling every 5 ms unless it names its own `pollMs`; `settings` are saved over the Store's, `workerUsage` is the runs' usage hook (none by default), and `slots`, `now` and `ready`
 * go to the floor fixture.
 */
export function workflowHost(directory: string, options: { slots?: number; config?: Partial<RunsConfig>; settings?: unknown; now?: () => string
  ready?: Promise<void>; workerUsage?: RunsHooks['workerUsage'] } = {}) {
  const { config, workerUsage, ...floor } = options
  const h = floorHost(directory, floor)
  const relayFailure = vi.fn((requestId: string, text: string) => { h.brain.relay(requestId, text) })
  const stopTicket = vi.fn((ticketId: string, reason: string) => { h.engine.stopTicket(ticketId, reason) })
  const logger = { info: vi.fn<(format: string, ...args: unknown[]) => void>(), warn: vi.fn<(format: string, ...args: unknown[]) => void>() }
  // The engine is constructed on the host's context at once, as the Loader's `workflow-engine` row provides it before the
  // Source's row starts; a plugged engine would come up a few microtasks later, after this host's first drive.
  const cordis = new Context()
  const workflowEngine = new WorkflowEngine(cordis)
  const runs = new WorkflowRuns({ sources: h.sources, context: h.context },
    { pollMs: { get: () => 5 }, offeredWarnSeconds: { get: () => Infinity }, usageWaitSeconds: { get: () => 0 }, concurrency: 16, maxAttempts: 1, recipe: '', ...config },
    logger, { relayFailure, stopTicket, ...workerUsage && { workerUsage } }, cordis)
  const unprovide = workflowEngine.registerProvider(runs.provider)
  const unregister = h.sources.register(workflowKind(runs))
  const started = runs.start()
  const context = h.context({ kind: 'workflow', health: ['workflow'] })
  const label = (trigger: string) => h.store.triggers.get(trigger)?.meta.label
  /** Lets the node admissions run, then launches what a slot allows. */
  const settle = async () => { await h.effects.idle(); h.launch() }
  /** The open node Ticket of the node labelled `node`. */
  const ticketOf = (node: string): Ticket | undefined => h.store.tickets.list().find(item => label(item.origin.triggerId) === node && !item.ended)
  /** Waits for the running Ticket of the node labelled `node`, then ends it with a report, freeing its slot. */
  async function report(node: string, summary: string, state: 'ready' | 'failed' = 'ready'): Promise<Ticket> {
    await until(async () => { await settle(); const ticket = ticketOf(node); return ticket && h.running().includes(ticket.id) })
    return h.report(ticketOf(node)!.id, summary, state)
  }
  /** The labels of the node Triggers this host raised, each with what the Engine answered it. */
  const received = () => h.receive.mock.calls.map(([trigger], index) => [trigger.meta.label, h.receive.mock.results[index]!.value] as const)
  /**
   * Holds the next Trigger of the node labelled `node` as a person does who decides on it before its run's admission runs: its
   * candidate is ignored with a reason that starts with `hold:`. Resolves to that Trigger's id.
   */
  function holdOn(node: string): Promise<string> {
    const take = h.receive.getMockImplementation()!
    return new Promise(resolve => {
      h.receive.mockImplementation(trigger => {
        const result = take(trigger)
        if (trigger.meta.label !== node || result !== 'stored') return result
        h.receive.mockImplementation(take)
        h.engine.decide(trigger.id, { kind: 'ignore', reason: `hold: ${node} waits` })
        resolve(trigger.id)
        return result
      })
    })
  }
  /** Requeues a held node's Trigger, as `orchestrator_trigger_requeue` does, and runs the pass that offers it to its run's admission again. */
  function requeue(trigger: string): void {
    if (!h.engine.reevaluate(trigger)) throw new Error(`${trigger} cannot be requeued`)
    h.engine.evaluateDue()
  }
  /**
   * Makes the run's admission of each node `blocked` names wait, as a `node-admit` effect that cannot decide yet does: the
   * effect queue tries it again every second. The function returned lets every node through again.
   */
  function blockAdmission(blocked: (node: string) => boolean = () => true): () => void {
    const decide = h.engine.decide.bind(h.engine)
    const spy = vi.spyOn(h.engine, 'decide').mockImplementation((trigger, outcome) => {
      if (outcome.kind === 'accept' && namesRunNodeRule(outcome.rules) && blocked(String(label(trigger)))) throw new Later()
      return decide(trigger, outcome)
    })
    return () => { spy.mockRestore() }
  }
  /** Stops this host as a killed process would leave the Store: the Source parks its calls and the Store closes. */
  async function stop() { unregister(); runs.stop(); await started; unprovide(); await h.stop() }
  const run = (id: string) => h.store.get(KV.workflow.run(id))
  const journal = (id: string) => KvJournal.text(context, id)
  return { ...h, runs, cordis, workflowEngine, logger, relayFailure, stopTicket, started, context, label, settle, ticketOf, report, received,
    holdOn, requeue, blockAdmission, stop, run, journal }
}
export type WorkflowHost = ReturnType<typeof workflowHost>
/** Waits until the node labelled `node` has a Ticket that a slot runs. */
export const running = (h: WorkflowHost, node: string) => until(async () => { await h.settle(); const ticket = h.ticketOf(node); return ticket && h.running().includes(ticket.id) })
/**
 * No Ticket was stopped. The Engine asks the Executor to stop the Assignments of every Ticket that ends, a completed one too,
 * so each `stop` call must be for a Ticket that had already completed.
 */
export function neverStopped(h: WorkflowHost): void {
  expect(h.store.tickets.list().map(ticket => ticket.ended?.outcome)).not.toContain('stopped')
  expect(h.executor.stop.mock.calls.map(([ticket]) => ticket.ended?.outcome)).toEqual(h.executor.stop.mock.calls.map(() => 'completed'))
}
