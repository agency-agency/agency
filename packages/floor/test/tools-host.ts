/**
 * The floor's worker tool set on the F5 fixture: real Prompts and resources over the fixture's Store and Engine. The MCP
 * bridge's specs drive the same tools through a control socket.
 */
import { Prompts } from '../src/app/prompts.ts'
import type { ResourceHost } from '../src/app/resources.ts'
import { floorTools, type ToolsHost } from '../src/app/tools/host.ts'
import type { CallerIdentity } from '../src/runtime-types.ts'
import type { Ticket } from '@factory-floor/core'
import type { FloorHost } from './fixture.ts'

/** A worker's tool names. */
export const WORKER_TOOLS = ['orchestrator_read', 'orchestrator_ack', 'orchestrator_thread_unrelated', 'orchestrator_thread_follow',
  'orchestrator_trigger_handback', 'orchestrator_inbox_read', 'orchestrator_inbox_ack', 'orchestrator_report']

export const PERSON: CallerIdentity = { role: 'person' }
/** The worker identity of `ticket`'s latest Assignment. */
export function workerOf(ticket: Ticket, worker = `fl-${ticket.id.slice(0, 12)}-a1`): CallerIdentity {
  return { role: 'worker', worker, ticket: ticket.id, assignment: ticket.assignments.at(-1)!.id }
}

/** The fixture's tool host. */
export function toolsHost(h: FloorHost) {
  const prompts = new Prompts(h.store, () => h.machine.promptMaxChars, () => [])
  const resources: ResourceHost = { store: h.store, sources: h.sources, prompts, promptVersion: () => prompts.current(), mayRead: () => true }
  const host: ToolsHost = { engine: h.engine, store: h.store, resources, sources: h.sources, sendReplies: async () => {} }
  return { host, tools: floorTools(host), stop: () => {} }
}
export type ToolsFixture = ReturnType<typeof toolsHost>
