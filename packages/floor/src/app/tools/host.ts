/**
 * The floor's tool sets by caller: the brain's set with the Source kinds' tools, the worker set bound to the caller's own
 * Ticket and Assignment, and none for anyone else. The control socket's `tools.list` and `tools.call` answer through it, so
 * one MCP bridge per terminal serves every worker without a worker ever naming its Ticket.
 */
import { z } from 'zod'
import { latestAssignment, runningAssignment, type Ticket } from '@factory-floor/core'
import type { CallerIdentity, FloorTools } from '../../runtime-types.ts'
import type { SourceRegistry } from '../../sources/registry.ts'
import type { BrainInbox } from '../brain-inbox.ts'
import { executorTools, type ExecutorToolsHost } from './executor.ts'
import { brainTools, type BrainToolsHost } from './main.ts'
import type { Tool } from './tool.ts'

/** What both tool sets need, as the composition holds it. */
export interface ToolsHost extends BrainToolsHost {
  readonly engine: BrainToolsHost['engine'] & ExecutorToolsHost['engine']
  readonly store: BrainToolsHost['store'] & ExecutorToolsHost['store']
  readonly brain: Pick<BrainInbox, 'relay' | 'notify' | 'delivery'>
  /** The registered Source kinds, whose tools join the brain's while each kind is registered. */
  readonly sources: Pick<SourceRegistry, 'tools' | 'claim'>
}

/** One tool as MCP lists it: the JSON Schema of what a caller sends. */
export interface ToolDescriptor { name: string; description: string; inputSchema: Record<string, unknown> }
/** A caller's tools; `none` says why there are none. */
export interface ToolListing { tools: ToolDescriptor[]; none?: string }
/** A tool's answer as MCP content: the result as JSON text, or the refusal with `isError`. */
export interface ToolResult { content: { type: 'text'; text: string }[]; isError?: true }

/** A caller's tools, or why it has none. */
interface Toolset { tools: Tool[]; none?: string }

const PERSON = 'A person has no orchestrator tools; the agency verbs do the same work over the control socket.'

/**
 * Why a worker's Assignment may not act for its Ticket, or nothing when it may. The Engine applies a report to the Ticket's
 * running or latest Assignment, so only the worker of that Assignment holds the Ticket's tools: a worker whose Assignment a
 * retry or a handoff replaced has none, and cannot report over its successor.
 */
function staleAssignment(ticket: Ticket, assignment: string): string | undefined {
  const current = runningAssignment(ticket) ?? latestAssignment(ticket)
  if (current?.id === assignment) return undefined
  return `Assignment ${assignment} is no longer the current one of ticket ${ticket.id}`
    + `${current ? ` (${current.id} is)` : ''}; this worker has no tools. Stop working and end the turn.`
}

function toolset(host: ToolsHost, caller: CallerIdentity): Toolset {
  switch (caller.role) {
    case 'person': return { tools: [], none: PERSON }
    case 'brain': return { tools: [...brainTools(host), ...host.sources.tools()] }
    case 'worker': {
      const ticket = host.store.tickets.get(caller.ticket)
      if (!ticket) return { tools: [], none: `Ticket ${caller.ticket} is unknown to this floor; this worker has no tools.` }
      const stale = staleAssignment(ticket, caller.assignment)
      return stale ? { tools: [], none: stale } : { tools: executorTools(host, ticket, caller.assignment) }
    }
  }
}

/**
 * A tool's input as plain JSON Schema: the input side, so an argument with a default is optional, as `schema.parse` supplies
 * it. The JSON round trip drops the non-enumerable `~standard` property zod 4.4 adds, and `$schema` is left out, as an MCP
 * `inputSchema` is a bare object schema.
 */
export function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...json } = JSON.parse(JSON.stringify(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }))) as Record<string, unknown>
  return json
}

const failure = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true })
const message = (error: unknown): string => error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error)

/** The floor's tool sets over `host`, for `FloorRuntime.tools`. */
export function floorTools(host: ToolsHost): FloorTools {
  return {
    toolsFor: caller => toolset(host, caller).tools,
    list: caller => {
      const { tools, none } = toolset(host, caller)
      return { tools: tools.map(item => ({ name: item.name, description: item.description, inputSchema: inputSchema(item.schema) })),
        ...none ? { none } : {} }
    },
    call: async (caller, name, args, signal) => {
      const { tools, none } = toolset(host, caller)
      const found = tools.find(item => item.name === name)
      if (!found) return failure(none ?? `There is no tool ${name} for this ${caller.role}; tools/list names the tools it has.`)
      const parsed = found.schema.safeParse(args ?? {})
      if (!parsed.success) return failure(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`)
      try {
        const value = await found.execute(parsed.data, signal)
        return { content: [{ type: 'text', text: JSON.stringify(value ?? null) }] }
      } catch (error) {
        return failure(message(error))
      }
    },
  }
}
