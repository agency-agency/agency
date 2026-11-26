// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/http.ts
// Changed: the read-only GET subset under /api/floor (overview, threads, tickets, a ticket, workers, views) as one dispatcher over the runtime; no writes, setup, prompts, settings, search or decisions; the route discipline is @factory-floor/webserver/route.
/**
 * The floor's JSON API under `/api/floor`: every answer is a read of the runtime, through the views the donor's panel used
 * (`app/views/*`) and the named SQL views of `agency view`. Nothing here changes the floor; a person changes it through the
 * `agency` CLI, so every change has its record.
 */
import { floorEstate } from '@factory-floor/floor/estate'
import { policyVersion } from '@factory-floor/floor/policy'
import { overview } from '@factory-floor/floor/views/overview'
import { THREAD_FILTERS, threadList } from '@factory-floor/floor/views/threads'
import { executorLoad, ticketDetail, ticketList } from '@factory-floor/floor/views/tickets'
import { isViewName, runView, viewDescription, VIEW_MAX_LIMIT, VIEW_NAMES } from '@factory-floor/floor/views-sql'
import { workerRows, type WebDeps } from './floor.ts'
import { statusLine } from './status.ts'

/** The ticket list filters: open Tickets, or one stage of `ticketStage` (the donor's `TICKET_FILTERS`). */
export const TICKET_FILTERS = ['open', 'person', 'working', 'idle', 'ended'] as const satisfies readonly Parameters<typeof ticketList>[1][]
export { THREAD_FILTERS }

/** The path every route of this module lives under. */
export const API_PREFIX = '/api/floor'

export interface ApiAnswer { status: number; value: unknown }

const notFound = (what: string): ApiAnswer => ({ status: 404, value: { error: 'not_found', message: what } })

/** A query integer: the fallback when absent or malformed, as the donor's `z.coerce…catch` read it; clamped to `max`. */
function integer(query: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = query.get(name)
  if (raw === null || !/^\d+$/.test(raw)) return fallback
  const value = Number(raw)
  return value < min ? fallback : Math.min(value, max)
}
function oneOf<T extends string>(query: URLSearchParams, name: string, values: readonly T[], fallback: T): T {
  const raw = query.get(name)
  return raw !== null && (values as readonly string[]).includes(raw) ? raw as T : fallback
}
const flag = (query: URLSearchParams, name: string): boolean => ['1', 'true', 'yes'].includes(query.get(name) ?? '')

/** `GET /api/floor/overview`: the status line, what needs the person, and the donor's operator overview. */
export function overviewAnswer(deps: WebDeps) {
  const { floor } = deps
  const { store } = floor
  const needsMe = floor.needsMe()
  return {
    status: statusLine(deps, needsMe.length),
    needsMe,
    overview: overview({ store, sources: floor.sources, links: floor.links() }, floor.health, policyVersion(store.settings()),
      executorLoad(store, floor.executor.activeCount())),
  }
}

/**
 * Answers one GET under `/api/floor`.
 * @param url - the request URL; its path picks the route, its query the page and filter.
 * @returns the status and JSON value; an unknown path or record is a 404. Only `estate`, which reads the intent directory,
 * answers asynchronously.
 */
export function floorApi(deps: WebDeps, url: URL): ApiAnswer | Promise<ApiAnswer> {
  const { floor } = deps
  const host = { store: floor.store, sources: floor.sources, links: floor.links() }
  const rest = url.pathname === API_PREFIX ? '' : url.pathname.slice(API_PREFIX.length + 1)
  let parts: string[]
  try { parts = rest.split('/').map(part => decodeURIComponent(part)) } catch { return notFound(url.pathname) }
  const query = url.searchParams
  const offset = integer(query, 'offset', 0, 0, Number.MAX_SAFE_INTEGER)
  const limit = (fallback: number, max: number) => integer(query, 'limit', fallback, 1, max)
  switch (parts[0]) {
    case 'overview':
      return parts.length === 1 ? { status: 200, value: overviewAnswer(deps) } : notFound(url.pathname)
    case 'threads':
      if (parts.length !== 1) return notFound(url.pathname)
      return { status: 200, value: threadList(host, oneOf(query, 'filter', THREAD_FILTERS, 'subscribed'), offset, limit(20, 1000)) }
    case 'tickets': {
      if (parts.length === 1) return { status: 200, value: ticketList(host, oneOf(query, 'state', TICKET_FILTERS, 'open'), offset, limit(20, 1000)) }
      if (parts.length !== 2 || !parts[1]) return notFound(url.pathname)
      const detail = ticketDetail(host, parts[1])
      return detail ? { status: 200, value: detail } : notFound(`no Ticket ${parts[1]}`)
    }
    case 'workers':
      return parts.length === 1 ? { status: 200, value: { workers: workerRows(deps, flag(query, 'all')) } } : notFound(url.pathname)
    // `agency status --estate` and the brain's `orchestrator_estate` answer the same `floorEstate`.
    case 'estate':
      return parts.length === 1 ? floorEstate(deps.floor).then(value => ({ status: 200, value })) : notFound(url.pathname)
    case 'views': {
      if (parts.length === 1) return { status: 200, value: { views: VIEW_NAMES.map(name => ({ name, description: viewDescription(name) })) } }
      const name = parts[1] ?? ''
      if (parts.length !== 2 || !isViewName(name)) return notFound(`no view ${name}; views: ${VIEW_NAMES.join(', ')}`)
      const result = runView(floor.store.db, name, { nudgeMax: deps.idleNudgeMax, limit: limit(50, VIEW_MAX_LIMIT) }, id => floor.store.tickets.get(id))
      return { status: 200, value: { ...result, description: viewDescription(name) } }
    }
    default:
      return notFound(url.pathname)
  }
}
