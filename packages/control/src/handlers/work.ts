// A worker's `report`, the `tools.*` methods the MCP bridge proxies, and the workflow runs (`workflow.*`), which are the
// workflow Source's own tools: while that Source is off they answer `unavailable`.
import { z } from 'zod'
import { ControlError } from '@agency/rpc'
import type { ControlFloor, HandlerDeps } from './port.ts'
import { describe, parse, type ControlHandler, type HandlerCall } from './router.ts'

type SourceTool = ReturnType<ControlFloor['sources']['tools']>[number]

const ToolCallSchema = z.object({ name: z.string().min(1), arguments: z.unknown().optional() }).strict()
/** A report's params; the tool's own schema checks them. A `ticket` is ignored: a worker reports on its own Ticket only. */
const ReportSchema = z.object({
  state: z.string(), summary: z.string(), human_action: z.string().nullish(), question_for_trigger_id: z.string().optional(),
  reply_to_trigger_id: z.string().optional(), pr_number: z.number().int().nullish(), ticket: z.string().optional(),
}).strict()
const RunSchema = z.object({ run: z.string().min(1) }).strict()

/** The workflow methods and the Source tool each one calls, with how its params become the tool's arguments. */
const WORKFLOW: Record<string, { tool: string; args(params: unknown, call: HandlerCall): unknown }> = {
  'workflow.start': { tool: 'orchestrator_workflow_start', args: params => params ?? {} },
  'workflow.status': { tool: 'orchestrator_workflow_status',
    args: params => { const { run } = parse(z.object({ run: z.string().min(1).optional() }).strict(), params); return run ? { run_id: run } : {} } },
  'workflow.ls': { tool: 'orchestrator_workflow_status', args: params => { parse(z.object({}).strict(), params); return {} } },
  'workflow.trace': { tool: 'orchestrator_workflow_trace', args: params => ({ run_id: parse(RunSchema, params).run }) },
  'workflow.abort': { tool: 'orchestrator_workflow_abort',
    args: params => { const { run, reason } = parse(RunSchema.extend({ reason: z.string().optional() }), params); return { run_id: run, ...reason ? { reason } : {} } } },
  'workflow.hold': { tool: 'orchestrator_workflow_hold',
    args: (params, call) => { const { run, reason } = parse(RunSchema.extend({ reason: z.string().optional() }), params); return { run_id: run, by: describe(call.identity), ...reason ? { reason } : {} } } },
  'workflow.resume': { tool: 'orchestrator_workflow_resume', args: params => ({ run_id: parse(RunSchema, params).run }) },
}

/**
 * Runs the caller's own worker tool `name` with `args`, as the tool host issues it to the worker of its Ticket's current
 * Assignment, and answers with that Ticket and the tool's result. A person, or a worker whose Assignment a retry or a
 * handoff replaced, is refused `forbidden`.
 */
export async function workerTool(floor: Pick<ControlFloor, 'tools'>, call: HandlerCall, name: string, args: unknown): Promise<{ ticket: string } & Record<string, unknown>> {
  const { identity } = call
  if (identity.role !== 'worker') throw new ControlError('forbidden', `only a worker calls ${name}, on its own Ticket`)
  const tool = floor.tools.toolsFor(identity).find(item => item.name === name)
  if (!tool) {
    const { none } = floor.tools.list(identity)
    throw new ControlError('forbidden', none ?? `worker ${identity.worker} may not call ${name} on ticket ${identity.ticket}`)
  }
  return { ticket: identity.ticket, ...await tool.execute(tool.schema.parse(args), call.signal) as Record<string, unknown> }
}

export function workHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { floor } = deps
  const sourceTool = (name: string): SourceTool => {
    const found = floor.sources.tools().find(tool => tool.name === name)
    if (!found) throw new ControlError('unavailable', 'the workflow Source is not running on this floor', { hint: 'enable the source-workflow row' })
    return found
  }
  const workflow = Object.fromEntries(Object.entries(WORKFLOW).map(([method, route]): [string, ControlHandler] => [method,
    async (params, call: HandlerCall) => {
      const found = sourceTool(route.tool)
      return found.execute(found.schema.parse(route.args(params, call)), call.signal)
    }]))
  return {
    ...workflow,
    report: async (params, call) => {
      const { ticket: _ticket, ...args } = parse(ReportSchema, params)
      const { ticket, ...result } = await workerTool(floor, call, 'orchestrator_report', args)
      return { ticket, state: args.state, ...result }
    },
    'tools.list': (_params, call) => floor.tools.list(call.identity),
    'tools.call': (params, call) => {
      const { name, arguments: args } = parse(ToolCallSchema, params)
      return floor.tools.call(call.identity, name, args ?? {}, call.signal)
    },
  }
}
