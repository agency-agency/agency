// The floor's own methods: `whoami`, `status`, `pause`/`resume`, `ps`, `say`, and the candidates (`eval.*`).
import { z } from 'zod'
import { type Candidate, type Trigger } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { ticketAgency } from '@factory-floor/floor/agency'
import { say } from '@factory-floor/floor/sources/direct'
import { isNodeTrigger } from '@factory-floor/floor/sources/workflow-admission'
import { runView } from '@factory-floor/floor/views-sql'
import type { WorkerView } from '@factory-floor/floor/runtime-types'
import { ControlError } from '@agency/rpc'
import type { StatusResult } from '../protocol.ts'
import type { HandlerDeps } from './port.ts'
import { parse, type ControlHandler } from './router.ts'

/** The longest trigger text `eval.ls` shows; `eval.read` shows each in full. */
const PREVIEW_CHARS = 500

const count = (deps: HandlerDeps, sql: string): number => Number((deps.floor.store.db.prepare(sql).get() as { n: number }).n)

export function status(deps: HandlerDeps): StatusResult {
  const { floor, hc } = deps
  const workers = floor.executor.workers?.()
  const brain = floor.store.keys(KV.workers.binding).map(key => floor.store.get(key)).find(binding => binding?.role === 'brain')
  const terminal = brain && hc.state.core?.id === brain.core ? hc.terminal(brain.address) : undefined
  return {
    paused: floor.paused(),
    health: Object.entries(floor.health).map(([name, health]) => ({ name, state: health.state, detail: health.detail, ...health.at ? { at: health.at } : {} })),
    counts: {
      open: count(deps, 'SELECT COUNT(*) AS n FROM ticket WHERE open = 1'),
      running: count(deps, `SELECT COUNT(*) AS n FROM ticket WHERE open = 1 AND value ->> '$.assignments[#-1].state' = 'running'`),
      evaluating: count(deps, `SELECT COUNT(*) AS n FROM thread WHERE value -> '$.evaluating' IS NOT NULL`),
      needsMe: runView(floor.store.db, 'needs-me', { nudgeMax: deps.idleNudgeMax, limit: 1000 }, id => floor.store.tickets.get(id)).rows.length,
    },
    workers: { running: workers?.running ?? floor.executor.activeCount(), held: workers?.held.map(hold => ({ ...hold })) ?? [] },
    hc: { connected: hc.state.connected, core: hc.state.core?.id ?? null, version: hc.state.core?.version ?? null, why: hc.state.why },
    brain: brain ? { worker: brain.worker, address: brain.address, status: terminal?.status?.state ?? null, live: terminal?.state === 'live' } : null,
    web: { port: deps.webPort() },
  }
}

/** A worker as `ps` shows it: its binding joined with what hc's stream says of its terminal now. */
function psRow(deps: HandlerDeps, view: WorkerView) {
  const terminal = deps.hc.state.core?.id === view.core ? deps.hc.terminal(view.address) : undefined
  const ticket = view.ticket ? deps.floor.store.tickets.get(view.ticket) : undefined
  return { ...view, agency: ticketAgency(ticket), hc: terminal ? { state: terminal.state, status: terminal.status?.state ?? null, turn: terminal.turn } : null }
}

const PauseSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict()
const PsSchema = z.object({ all: z.boolean().optional(), agency: z.string().trim().min(1).optional() }).strict()
const SaySchema = z.object({ text: z.string(), to: z.string().min(1).optional(), id: z.string().optional(), recipe: z.string().optional() }).strict()
const EvalSchema = z.object({ evalId: z.string().min(1) }).strict()
const DecideSchema = z.object({ evalId: z.string().min(1), outcome: z.unknown() }).strict()

/**
 * Whether a person or the brain decides `candidate`. One made only of workflow node Triggers is the run's to admit (its
 * `node-admit` effect accepts it a few milliseconds after its Eval opens), so it is never listed as waiting.
 */
export const decidedByPeople = (candidate: { triggers: readonly Pick<Trigger, 'source' | 'meta'>[] }): boolean => !candidate.triggers.every(isNodeTrigger)

/** The candidates whose Eval waits for a person's or the brain's decision now, oldest first. */
function candidates(deps: HandlerDeps): Candidate[] {
  const { store, engine } = deps.floor
  return store.threads.active().flatMap(thread => {
    const evaluating = thread.evaluating
    const candidate = evaluating && engine.candidate(evaluating.primary ?? evaluating.triggerIds[0]!)
    return candidate && candidate.evalId === evaluating.id && decidedByPeople(candidate) ? [candidate] : []
  }).sort((a, b) => (a.thread.evaluating?.startedAt ?? '').localeCompare(b.thread.evaluating?.startedAt ?? ''))
}

function candidateView(candidate: Candidate, full: boolean) {
  const evaluating = candidate.thread.evaluating
  return {
    evalId: candidate.evalId, thread: candidate.thread.key, strength: candidate.strength, policyVersion: candidate.policyVersion,
    ...evaluating ? { startedAt: evaluating.startedAt, deadline: evaluating.deadline, ...evaluating.delivered ? { delivered: evaluating.delivered } : {} } : {},
    triggers: candidate.triggers.map(trigger => ({ id: trigger.id, source: trigger.source, actor: trigger.actor, human: trigger.human, at: trigger.at,
      ...trigger.addressed ? { addressed: trigger.addressed } : {},
      text: full || trigger.text.length <= PREVIEW_CHARS ? trigger.text : `${trigger.text.slice(0, PREVIEW_CHARS)}…` })),
    tickets: candidate.tickets.map(ticket => ({ id: ticket.id, title: ticket.title, ...ticket.ended ? { ended: ticket.ended } : {} })),
  }
}

export function floorHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { floor } = deps
  const origin = (role: string) => role === 'brain' ? 'tool' as const : 'panel' as const
  const pause = (paused: boolean): ControlHandler => async (params, call) => {
    const reason = paused ? parse(PauseSchema, params).reason : parse(z.object({ reason: z.string().max(500).optional() }).strict(), params).reason
    const result = await floor.settings.pause(paused, origin(call.identity.role))
    floor.store.appendEvent({ type: paused ? 'floor.paused' : 'floor.resumed', at: new Date().toISOString(),
      data: { by: call.identity.role === 'brain' ? call.identity.worker : 'person', ...reason ? { reason } : {} } })
    return result
  }
  return {
    whoami: (_params, call) => call.hello,
    status: () => status(deps),
    pause: pause(true),
    resume: pause(false),
    ps: params => {
      const { all, agency } = parse(PsSchema, params)
      return floor.workers.list(all ? { all } : {}).map(view => psRow(deps, view)).filter(row => agency === undefined || row.agency === agency)
    },
    say: (params, call) => {
      const request = parse(SaySchema, params)
      return say(floor, { ...request, by: call.identity.role === 'brain' ? call.identity.worker : 'person' })
    },
    'eval.ls': () => candidates(deps).map(candidate => candidateView(candidate, false)),
    'eval.read': params => {
      const { evalId } = parse(EvalSchema, params)
      const candidate = candidates(deps).find(item => item.evalId === evalId)
      if (!candidate) throw new ControlError('not_found', `no candidate waits under Eval ${evalId}`, { hint: 'eval.ls lists the waiting ones' })
      return candidateView(candidate, true)
    },
    'eval.decide': params => {
      const { evalId, outcome } = parse(DecideSchema, params)
      return floor.assessor.decideFromPerson(evalId, outcome)
    },
  }
}
