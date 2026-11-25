// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/fixtures/workflow.ts
// Changed: built on the floor fixture (`floorHost`); no seeded settings, as the run admits its nodes; `report` and `settle` drive the node-admit effect and the stand-in executor.
/**
 * The workflow Source on the floor fixture: a real Store and Engine, the run's nodes admitted by the `node-admit` effect with
 * no Eval of the brain, and a stand-in executor that launches node Tickets on a number of slots and that the test ends by
 * reporting. A second host on the same directory is a restart.
 */
import { join } from 'node:path'
import { vi } from 'vitest'
import type { Ticket } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { workflowKind } from '../../src/sources/workflow.ts'
import { WorkflowRuns, type RunsConfig } from '../../src/sources/workflow-runs.ts'
import { KvJournal } from '../../src/sources/workflow-store.ts'
import { floorHost } from '../fixture.ts'

/** The three-node fixture script the interpreter's own specs use. */
export const FIXTURE = join(import.meta.dirname, '..', '..', '..', 'workflow', 'test', 'fixtures', 'fixture-3.workflow.js')

/** Waits until `check` holds, at most 3 s. */
export const until = (check: () => unknown) => vi.waitFor(async () => { if (!await check()) throw new Error('not yet') }, { timeout: 3000, interval: 5 })

/**
 * One process's worth of the workflow Source on the Store in `directory`. `config` replaces the Source's machine settings,
 * polling every 5 ms unless it names its own `pollMs`; `settings` are saved over the Store's, as the floor fixture does.
 */
export function workflowHost(directory: string, options: { slots?: number; config?: Partial<RunsConfig>; settings?: unknown } = {}) {
  const h = floorHost(directory, { ...options.slots !== undefined && { slots: options.slots }, ...options.settings !== undefined && { settings: options.settings } })
  const relayFailure = vi.fn((requestId: string, text: string) => { h.brain.relay(requestId, text) })
  const stopTicket = vi.fn((ticketId: string, reason: string) => { h.engine.stopTicket(ticketId, reason) })
  const logger = { info: vi.fn<(format: string, ...args: unknown[]) => void>(), warn: vi.fn<(format: string, ...args: unknown[]) => void>() }
  const runs = new WorkflowRuns({ sources: h.sources, context: h.context },
    { pollMs: { get: () => 5 }, offeredWarnSeconds: { get: () => Infinity }, concurrency: 16, maxAttempts: 1, recipe: '', ...options.config },
    logger, { relayFailure, stopTicket })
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
  /** Stops this host as a killed process would leave the Store: the Source parks its calls and the Store closes. */
  async function stop() { unregister(); runs.stop(); await started; await h.stop() }
  const run = (id: string) => h.store.get(KV.workflow.run(id))
  const journal = (id: string) => KvJournal.text(context, id)
  return { ...h, runs, logger, relayFailure, stopTicket, started, context, label, settle, ticketOf, report, stop, run, journal }
}
export type WorkflowHost = ReturnType<typeof workflowHost>
