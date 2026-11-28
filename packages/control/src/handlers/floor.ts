// The floor's own methods: `whoami`, `status`, `pause`/`resume`, `ps` and `say`. Nothing here decides a request: rules admit
// them, and what a rule decided is in the estate and the event log.
import { z } from 'zod'
import { ticketAgency } from '@factory-floor/floor/agency'
import { say } from '@factory-floor/floor/sources/direct'
import type { WorkerView } from '@factory-floor/floor/runtime-types'
import type { NeedsPerson, SourceStatus, StatusResult } from '../protocol.ts'
import type { HandlerDeps } from './port.ts'
import { parse, type ControlHandler } from './router.ts'

const count = (deps: HandlerDeps, sql: string): number => Number((deps.floor.store.db.prepare(sql).get() as { n: number }).n)

/** The Sources that are on, each with the health its kind reports (the worst of its entries; none reported is `unreported`). */
function sourcesOf(deps: HandlerDeps): SourceStatus[] {
  const { sources, health } = deps.floor
  const rank = { error: 3, paused: 2, starting: 1, ready: 0 } as const
  return sources.instances().filter(instance => instance.installed && instance.enabled).map((instance): SourceStatus => {
    const reported = (sources.kind(instance.id)?.health ?? []).flatMap(name => health[name] ? [{ name, ...health[name]! }] : [])
    const worst = reported.reduce<(typeof reported)[number] | undefined>((acc, item) => !acc || rank[item.state] > rank[acc.state] ? item : acc, undefined)
    return worst ? { id: instance.id, state: worst.state, detail: worst.detail } : { id: instance.id, state: 'unreported', detail: '' }
  })
}

/** What needs the person now, one line each: the Ticket or Decision, why, and the open question when there is one. */
function needsPerson(deps: HandlerDeps): NeedsPerson[] {
  return deps.floor.needsMe().map(item => item.kind === 'ticket'
    ? { kind: 'ticket', id: item.id, title: item.title, why: item.why, ...item.question !== undefined ? { question: item.question } : {}, ...item.ask ? { ask: item.ask } : {} }
    : { kind: 'decision', id: item.id, ...item.title !== undefined ? { title: item.title } : {}, why: item.why })
}

export function status(deps: HandlerDeps): StatusResult {
  const { floor, hc } = deps
  const workers = floor.executor.workers?.()
  const needs = needsPerson(deps)
  return {
    paused: floor.paused(),
    health: Object.entries(floor.health).map(([name, health]) => ({ name, state: health.state, detail: health.detail, ...health.at ? { at: health.at } : {} })),
    sources: sourcesOf(deps),
    counts: {
      open: count(deps, 'SELECT COUNT(*) AS n FROM ticket WHERE open = 1'),
      running: count(deps, `SELECT COUNT(*) AS n FROM ticket WHERE open = 1 AND value ->> '$.assignments[#-1].state' = 'running'`),
      needsMe: needs.length,
    },
    workers: { running: workers?.running ?? floor.executor.activeCount(), held: workers?.held.map(hold => ({ ...hold })) ?? [] },
    hc: { connected: hc.state.connected, core: hc.state.core?.id ?? null, version: hc.state.core?.version ?? null, why: hc.state.why },
    needsMe: needs,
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

export function floorHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { floor } = deps
  const pause = (paused: boolean): ControlHandler => async params => {
    const reason = paused ? parse(PauseSchema, params).reason : parse(z.object({ reason: z.string().max(500).optional() }).strict(), params).reason
    const result = await floor.settings.pause(paused, 'panel')
    floor.store.appendEvent({ type: paused ? 'floor.paused' : 'floor.resumed', at: new Date().toISOString(),
      data: { by: 'person', ...reason ? { reason } : {} } })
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
    say: params => say(floor, { ...parse(SaySchema, params), by: 'person' }),
  }
}
