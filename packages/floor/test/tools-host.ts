/**
 * The floor's tool sets on the F5 fixture: real Prompts, Settings and resources over the fixture's Store and Engine, and
 * an assessor that records what the brain decides. The MCP bridge's specs drive the same tools through a control socket.
 */
import { vi } from 'vitest'
import { TextCache } from '@factory-floor/store'
import { floorEstate, type Estate } from '../src/estate.ts'
import { Prompts } from '../src/app/prompts.ts'
import type { MainResourceHost } from '../src/app/resources.ts'
import { Settings } from '../src/app/settings.ts'
import { floorTools, type ToolsHost } from '../src/app/tools/host.ts'
import type { Assessment, BrainAssessor, EvalRead } from '../src/app/tools/main.ts'
import type { CallerIdentity } from '../src/runtime-types.ts'
import type { Ticket } from '@factory-floor/core'
import type { FloorHost } from './fixture.ts'

/** The reserved rule of the workflow Source's run nodes (F10's `RUN_NODE_RULE`). */
export const RUN_NODE = 'run-node'

/** The brain's tool names, in the order the brain set lists them. */
export const BRAIN_TOOLS = ['orchestrator_read', 'orchestrator_estate', 'orchestrator_route', 'orchestrator_ticket_retry', 'orchestrator_ticket_request_status',
  'orchestrator_ticket_note', 'orchestrator_trigger_requeue', 'orchestrator_eval', 'orchestrator_eval_read', 'orchestrator_eval_decide',
  'orchestrator_reply', 'orchestrator_thread_unsubscribe', 'orchestrator_settings_save', 'orchestrator_policy_sync', 'orchestrator_prompts_save']
/** A worker's tool names. */
export const WORKER_TOOLS = ['orchestrator_read', 'orchestrator_ack', 'orchestrator_thread_unrelated', 'orchestrator_thread_follow',
  'orchestrator_trigger_handback', 'orchestrator_report']

export const BRAIN: CallerIdentity = { role: 'brain', worker: 'fl-brain' }
export const PERSON: CallerIdentity = { role: 'person' }
/** The worker identity of `ticket`'s latest Assignment. */
export function workerOf(ticket: Ticket, worker = `fl-${ticket.id.slice(0, 12)}-a1`): CallerIdentity {
  return { role: 'worker', worker, ticket: ticket.id, assignment: ticket.assignments.at(-1)!.id }
}

/**
 * The fixture's tool host. `estate` answers `orchestrator_estate`; by default it is `floorEstate` over the fixture's Store,
 * Sources and recipes with no workers report and no workers (register an intent kind to point it at a directory).
 */
export function toolsHost(h: FloorHost, options: { estate?: () => Promise<Estate> } = {}) {
  const lifetime = new AbortController()
  const prompts = new Prompts(h.store, () => h.machine.promptMaxChars, () => [])
  const requestPass = vi.fn<() => void>()
  const settings = new Settings({ store: h.store, sources: h.sources, engine: h.engine, health: h.board, lifetime: lifetime.signal,
    brain: h.brain, sourceHost: { sources: h.sources, context: h.context }, requestPass })
  const resources: MainResourceHost = { store: h.store, pages: new TextCache(1_000_000), sources: h.sources, prompts, masterId: 'brain',
    promptVersion: () => prompts.current(), mayRead: () => true, settings,
    promptStatus: () => ({ revision: prompts.current().revision, notificationPending: false, sessions: [] }) }
  const decided: { triggerId: string; assessment: Assessment }[] = []
  const reads: EvalRead[] = []
  const assessor: BrainAssessor = {
    context: async triggerId => ({ trigger_id: triggerId }),
    read: async read => { reads.push(read); return { read } },
    decide: async (triggerId, assessment) => { decided.push({ triggerId, assessment }); return { state: assessment.decision, reason: assessment.reason } },
  }
  const warnings: string[] = []
  const host: ToolsHost = { engine: h.engine, store: h.store, prompts, brain: h.brain, settings, assessor, resources, sources: h.sources,
    reservedRules: [RUN_NODE], requestPass, sendReplies: async () => {}, quietly: run => run(), takesInput: () => true,
    warn: message => { warnings.push(message) },
    estate: options.estate ?? (() => floorEstate({ machine: h.machine, store: h.store, sources: h.sources, executor: {}, workers: { list: () => [] },
      paused: () => h.store.settings().paused })) }
  return { host, tools: floorTools(host), decided, reads, warnings, requestPass, stop: () => { lifetime.abort() } }
}
export type ToolsFixture = ReturnType<typeof toolsHost>
