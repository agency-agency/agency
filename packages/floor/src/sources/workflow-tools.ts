// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/workflow-tools.ts
// Changed: typed against `WorkflowToolRuns` (F10's runs implement it); `recipe` is the default worker route, `pair` its alias.
/** The brain's workflow tools: `orchestrator_workflow_start` starts a run of a script, `orchestrator_workflow_status` reads runs. */
import { z } from 'zod'
import { sourceTool, type SourceTool } from './kind.ts'

/** The arguments of `orchestrator_workflow_start`, which the workflow runs' `startRun` takes. */
export const WorkflowStartSchema = z.object({
  script: z.string().min(1).describe('Path, absolute or relative to cwd.'),
  cwd: z.string().regex(/^\//, 'An absolute path').describe('Absolute directory all nodes work in.'),
  args: z.unknown().optional().describe('Value the script reads as args.'),
  recipe: z.string().min(1).optional().describe('Default worker recipe; nodes may override it.'),
  pair: z.string().min(1).optional().describe('The former name of recipe, accepted as its alias.'),
  max_agents: z.number().int().min(1).max(1_000_000).optional().describe('Lifetime agent() call cap including replay; default 1000, persisted across restart. Separate from time and worker limits.'),
  trigger_id: z.string().min(1).optional().describe('The request\'s trigger; repeating it with the same script, cwd and args returns its run.'),
}).strict()
export type WorkflowStart = z.infer<typeof WorkflowStartSchema>
/** What the workflow tools need of the workflow runs. */
export interface WorkflowToolRuns {
  startRun(request: WorkflowStart): Promise<unknown>
  status(runId?: string): unknown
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
  ]
}
