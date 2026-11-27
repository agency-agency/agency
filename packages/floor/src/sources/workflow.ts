// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/workflow.ts
// Changed: `recipe` for `pair`; nodes are admitted by their run (`workflow-admission.ts`), not by an Eval; the failure relay goes to the brain; abort stops node Tickets; plugin name and imports re-pointed; the Source is the `workflowEngine`'s provider (WK); node usage asked of the `floor/worker-usage` listeners (N4).
/**
 * Workflow Source kind and Cordis plugin entry: runs workflow scripts, each `agent()` call a node Trigger that becomes a Ticket
 * without an Eval of its own. The plugin also injects the floor's workflow contract, the `workflowEngine` service, and is its
 * provider while it lives: every run goes through the engine and its `workflow/*` events.
 */
import type { Context } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { z } from 'zod'
import type { SourceKind } from './kind.ts'
import { knownKeys, orchestratorOf, SOURCE_INJECT } from './plugin.ts'
import { WorkflowRuns } from './workflow-runs.ts'
import { workflowTools } from './workflow-tools.ts'
import { MAX_ATTEMPTS, SOURCE } from './workflow-trigger.ts'

export { SOURCE } from './workflow-trigger.ts'
/**
 * The Source's machine settings. `pollMs`, `offeredWarnSeconds` and `usageWaitSeconds` apply without a restart, as the waiting
 * nodes read them at each use; changing another remounts the plugin, which resumes every run from its journal.
 */
export const Config = s.object({
  pollMs: s.number().min(500).max(60000).step(1).default(2000)
    .description('How often a node that waits reads its ticket for a failed or blocked report, in milliseconds; a node settles as soon as its ticket ends.').volatile(),
  offeredWarnSeconds: s.number().min(60).max(604800).step(1).default(3600)
    .description('How long a node may stay offered before its admission runs until the log warns once and the health detail counts it, in seconds; nothing here expires it.').volatile(),
  concurrency: s.number().min(1).step(1)
    .description('agent() calls of one run in flight at once, when a recipe wants a bound; unset, the run has none, because each call is a Ticket and a worker and no number limits how many run.'),
  maxAttempts: s.number().min(1).max(MAX_ATTEMPTS).step(1).default(1)
    .description('Attempts at each agent() call, each one a new Trigger; with 1, a node whose ticket fails or whose reply does not match its schema returns null.'),
  usageWaitSeconds: s.number().min(0).max(600).step(1).default(30)
    .description('How long a node whose ticket ended waits for its workers to end before it reads the tokens their transcripts report, in seconds; a worker still in the turn of its report has not written that turn yet, so 0 reads at once and charges the budget too little.').volatile(),
  recipe: s.string().default('')
    .description('The worker recipe of the nodes of a run that names none; empty leaves the choice to the Executor\'s default recipe.'),
})
export type WorkflowConfig = ReturnType<typeof Config>

/** The workflow kind: its nodes are senderless, and the run's admission accepts each node of a running run (no Eval per node). */
export const workflowKind = (runs: Pick<WorkflowRuns, 'startRun' | 'status' | 'abort' | 'trace' | 'ticketEnded'>): SourceKind<Record<string, never>> => ({
  kind: SOURCE,
  title: { zh: '工作流', en: 'Workflows' },
  description: { zh: '运行工作流脚本；脚本的每个 agent() 调用成为一张工单，运行已获接受，节点不再单独研判。',
    en: 'Runs workflow scripts; each agent() call of a script becomes a ticket, admitted by its accepted run without an Eval of its own.' },
  schema: z.object({}).strict(),
  fields: [],
  health: [SOURCE],
  scope: () => ({ listened: true, observed: true, row: SOURCE }),
  tools: workflowTools(runs),
  ticketEnded: ticket => { runs.ticketEnded(ticket) },
})

export const name = 'source-workflow'
export const inject = [...SOURCE_INJECT, 'workflowEngine']
export function apply(ctx: Context, config: WorkflowConfig): void {
  knownKeys(ctx, name, config, Config.dict)
  ctx.effect(() => {
    const floor = orchestratorOf(ctx)
    const runs = new WorkflowRuns(floor, config, ctx.logger(name), {
      relayFailure: (requestId, text) => { floor.brain.relay(requestId, text) },
      stopTicket: (ticketId, reason) => { floor.engine.stopTicket(ticketId, reason) },
      workerUsage: worker => ctx.serial('floor/worker-usage', worker),
    }, ctx)
    const unprovide = ctx.workflowEngine.registerProvider(runs.provider)
    const unregister = floor.sources.register(workflowKind(runs))
    // An unhandled rejection would end the floor, so a failure that escapes the start becomes the Source's health.
    const running = runs.start().catch((error: unknown) => {
      floor.context({ kind: SOURCE, health: [SOURCE] }).report(SOURCE, { state: 'error', detail: String(error) })
    })
    // Stop the runs first (each run's fiber is disposed, which cancels its engine run), so nothing reports to the kind's
    // entries after they are released; the engine then has no provider until the next start.
    return async () => { runs.stop(); await running; unregister(); unprovide() }
  }, 'workflow: source kind and runs')
}
