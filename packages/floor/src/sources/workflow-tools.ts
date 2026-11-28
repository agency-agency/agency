// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/workflow-tools.ts
// Changed: typed against `WorkflowToolRuns` (the runs implement it); `recipe` is the default worker route, `pair` its alias; adds `_abort` and `_trace`; adds `_hold` and `_resume` (S1); `budget`, the run's token ceiling (L2).
/**
 * The workflow Source's tools: `orchestrator_workflow_start` starts a run of a script, `orchestrator_workflow_status` reads
 * runs, `orchestrator_workflow_abort` ends one, `orchestrator_workflow_hold` and `_resume` hold one between nodes and release it,
 * `orchestrator_workflow_trace` reads its journal. The control socket's
 * `workflow.*` methods call the same tools.
 */
import { z } from 'zod'
import { sourceTool, type SourceTool } from './kind.ts'

/** The largest token budget a run takes. */
export const MAX_BUDGET = 1_000_000_000
/** The arguments of `orchestrator_workflow_start`, which the workflow runs' `startRun` takes. */
export const WorkflowStartSchema = z.object({
  script: z.string().min(1).describe('Path, absolute or relative to cwd.'),
  cwd: z.string().regex(/^\//, 'An absolute path').describe('Absolute directory all nodes work in.'),
  args: z.unknown().optional().describe('Value the script reads as args.'),
  recipe: z.string().min(1).optional().describe('Default worker recipe; nodes may override it.'),
  pair: z.string().min(1).optional().describe('The former name of recipe, accepted as its alias.'),
  max_agents: z.number().int().min(1).max(1_000_000).optional().describe('Lifetime agent() call cap including replay; default 1000, persisted across restart. Separate from time and worker limits.'),
  budget: z.number().int().min(1).max(MAX_BUDGET).optional().describe('Token ceiling for the whole run: output tokens the nodes reported, nested workflows included. A node admitted once it is spent is refused and answers null; the script reads it as budget. Default none, persisted across restart.'),
  trigger_id: z.string().min(1).optional().describe('The request\'s trigger; repeating it with the same script, cwd and args returns its run.'),
}).strict()
export type WorkflowStart = z.infer<typeof WorkflowStartSchema>
/** What the workflow tools need of the workflow runs. */
export interface WorkflowToolRuns {
  startRun(request: WorkflowStart): unknown
  status(runId?: string): unknown
  abort(runId: string, reason?: string): unknown
  hold(runId: string, by?: string, reason?: string): unknown
  resume(runId: string): unknown
  trace(runId: string): unknown
}

export function workflowTools(runs: WorkflowToolRuns): SourceTool[] {
  return [
    sourceTool({
      name: 'orchestrator_workflow_start',
      description: 'Start a requested script in cwd. Each agent() call becomes a node Ticket that runs without an Eval. For a Source request pass trigger_id; for a person\'s direct request omit it. Retain run_id and collect pending answers without repeating start.',
      schema: WorkflowStartSchema,
      execute: async args => runs.startRun(args),
    }),
    sourceTool({
      name: 'orchestrator_workflow_status',
      description: 'Read run/node state; omit run_id for newest runs. Held/unavailable nodes wait for trigger requeue.',
      schema: z.object({ run_id: z.string().min(1).optional() }).strict(),
      execute: async args => ({ runs: runs.status(args.run_id) }),
    }),
    sourceTool({
      name: 'orchestrator_workflow_abort',
      description: 'End a running run: its open node Tickets stop, no node starts again, and the run ends failed with the error aborted. Only on a person\'s request.',
      schema: z.object({ run_id: z.string().min(1), reason: z.string().trim().min(1).max(500).optional() }).strict(),
      execute: async args => ({ run: runs.abort(args.run_id, args.reason) }),
    }),
    sourceTool({
      name: 'orchestrator_workflow_hold',
      description: 'Hold a running run between nodes: the nodes already running finish and are journaled, no new node starts, and the run stays held, across a restart too, until it is resumed. Only on a person\'s request.',
      schema: z.object({ run_id: z.string().min(1), by: z.string().trim().min(1).max(200).optional(), reason: z.string().trim().min(1).max(500).optional() }).strict(),
      execute: async args => ({ run: runs.hold(args.run_id, args.by, args.reason) }),
    }),
    sourceTool({
      name: 'orchestrator_workflow_resume',
      description: 'Release a held run: it goes on from its journal, and no node that finished runs again. Only on a person\'s request.',
      schema: z.object({ run_id: z.string().min(1) }).strict(),
      execute: async args => ({ run: runs.resume(args.run_id) }),
    }),
    sourceTool({
      name: 'orchestrator_workflow_trace',
      description: 'Read a run\'s journal, one record per line, as the interpreter wrote it.',
      schema: z.object({ run_id: z.string().min(1) }).strict(),
      execute: async args => runs.trace(args.run_id),
    }),
  ]
}
