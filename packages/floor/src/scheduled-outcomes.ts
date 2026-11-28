/**
 * What a scheduled item did: its recent occurrences, each with what it became (a Ticket or a workflow run) and how that ended.
 * It is a read over records the floor already keeps: the occurrence's Trigger, the Decision on its Thread, the Ticket or the
 * run the Source noted for it. It writes nothing and keeps no cursor, so it cannot disagree with the Ticket or the run.
 * The clock and the item files stay outside the floor (the `scheduled` verbs of the heartbeat's own CLI list items and the
 * records it dropped); this answers what the floor made of those records. An accepted record is not a finished run: `open`
 * says it became something that has not ended.
 */
import { reasonText, threadKey, type Decision, type Ticket, type Trigger } from '@factory-floor/core'
import { KV, type Store } from '@factory-floor/store'
import { OCCURRENCE_RUN, SOURCE, type ScheduledMeta } from './sources/scheduled.ts'

/**
 * Where an occurrence stands, the first that holds:
 * - `superseded`: a later due record of the same item was read in the same round, so this one never ran;
 * - `refused`: the Source's scope or a Decision (`ignore`, `stop`) turned it away, with the reason;
 * - `queued`: nothing was made of it yet: no Decision, a Decision of `unavailable`, or a workflow request whose run has not started;
 * - `open`: it became a Ticket or a run that has not ended;
 * - `ended`: it became a Ticket or a run that ended, with `outcome`;
 * - `unknown`: it names a run or a Ticket the Store does not hold.
 */
export type OccurrenceState = 'superseded' | 'refused' | 'queued' | 'open' | 'ended' | 'unknown'

/** What an occurrence became: the Ticket of its work, or the workflow run it started. */
export type Became = { kind: 'ticket'; id: string; title: string } | { kind: 'run'; id: string; name: string }

/** One occurrence of a scheduled item, with its outcome. */
export interface OccurrenceOutcome {
  /** The record's file name without `.json`, as the heartbeat names it. */
  occurrence: string
  trigger_id: string
  /** The producer's namespace: the agency the item belongs to, by its id. */
  agency: string
  item: string
  kind: ScheduledMeta['kind']
  /** The occurrence's due instant; for a manual run, when it was requested. */
  due: string
  /** Earlier due occurrences of the item this one stands for, which did not run. */
  missed: number
  recipe?: string
  state: OccurrenceState
  /** How what it became ended: a Ticket's outcome (`completed`, `merged`, `closed`, `dropped`, `stopped`) or a run's (`completed`, `failed`). */
  outcome?: string
  /** When it ended. */
  ended_at?: string
  /** Why, when there is a reason: the refusal, what a person or the host said at the end, a run's error, what waits. */
  reason?: string
  became?: Became
}

/** What a `scheduled.outcomes` call reads. */
export interface ScheduledOutcomes {
  at: string
  /** The item asked for, when one was. */
  item?: string
  /** Newest due first. */
  occurrences: OccurrenceOutcome[]
  /** Older occurrences exist than `limit` showed. */
  more: boolean
}

/** What the read model needs of the floor: the Store's records and its reads. */
export type OutcomeStore = Pick<Store, 'get' | 'tickets' | 'threads' | 'decisions' | 'triggers' | 'read'>

export const DEFAULT_LIMIT = 20

const meta = (trigger: Trigger): Partial<ScheduledMeta> => trigger.meta as Partial<ScheduledMeta>
/** Whether a Trigger is a scheduled occurrence the Source made. */
export const isOccurrence = (trigger: Trigger | undefined): trigger is Trigger =>
  trigger?.source === SOURCE && typeof meta(trigger).occurrence === 'string' && typeof meta(trigger).item === 'string'

/** The identity a workflow run carries of the occurrence that started it, for `workflow status`. */
export interface OccurrenceRef { occurrence: string; trigger_id: string; agency: string; item: string; kind: ScheduledMeta['kind']; due: string }
/** The occurrence a run was started for (`requestedBy` is its Trigger id), or undefined for a run a person or another Source started. */
export function occurrenceRef(store: { triggers: { get(id: string): Trigger | undefined } }, requestedBy: string | undefined): OccurrenceRef | undefined {
  const trigger = requestedBy === undefined ? undefined : store.triggers.get(requestedBy)
  if (!isOccurrence(trigger)) return undefined
  const { occurrence, agency, namespace, item, kind, due } = meta(trigger) as ScheduledMeta
  return { occurrence, trigger_id: trigger.id, agency: agency ?? namespace, item, kind, due }
}

/** The Ticket an occurrence's Decision accepted, else the newest of its Thread's Tickets that came from this Trigger. */
function ticketOf(store: OutcomeStore, trigger: Trigger, decision: Decision | undefined): Ticket | undefined {
  const named = decision?.ticketId === undefined ? undefined : store.tickets.get(decision.ticketId)
  if (named) return named
  const subscribed = store.threads.get(threadKey(trigger.threads[0]!))?.subscriptions ?? []
  return subscribed.flatMap(id => store.tickets.get(id) ?? []).filter(ticket => ticket.origin.triggerIds.includes(trigger.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)
}

/** The newest Decision that concerns this Trigger on its Thread. */
const decisionOf = (store: OutcomeStore, trigger: Trigger): Decision | undefined =>
  store.decisions.byThread(threadKey(trigger.threads[0]!)).filter(decision => decision.triggerIds.includes(trigger.id)).at(-1)

/** How one occurrence stands: what its Trigger, its Decision and the Ticket or run the Source noted for it say. */
export function outcomeOf(store: OutcomeStore, trigger: Trigger): OccurrenceOutcome {
  const m = meta(trigger) as ScheduledMeta
  const head = { occurrence: m.occurrence, trigger_id: trigger.id, agency: m.agency ?? m.namespace, item: m.item, kind: m.kind, due: m.due, missed: m.missed,
    ...m.recipe !== undefined && { recipe: m.recipe } }
  if (m.superseded) return { ...head, state: 'superseded', reason: 'a later due record of the item was read with it' }
  if (m.workflow) {
    const noted = store.get(OCCURRENCE_RUN(trigger.id))
    if (!noted) return { ...head, state: 'queued', reason: 'its workflow run has not started' }
    const run = store.get(KV.workflow.run(noted.run))
    if (!run) return { ...head, state: 'unknown', reason: `the run ${noted.run} is not in the Store`, became: { kind: 'run', id: noted.run, name: m.workflow.script } }
    const became: Became = { kind: 'run', id: run.id, name: run.name }
    return run.state === 'running' ? { ...head, state: 'open', became }
      : { ...head, state: 'ended', outcome: run.state, ...run.endedAt && { ended_at: run.endedAt }, ...run.error && { reason: run.error }, became }
  }

  // A workflow occurrence is filtered by the Source's scope on purpose (no worker is asked); only a Ticket's occurrence is refused by it.
  const filtered = store.triggers.disposition(trigger.id)?.filtered
  if (filtered) return { ...head, state: 'refused', reason: reasonText(filtered) }
  const decision = decisionOf(store, trigger)
  if (!decision) return { ...head, state: 'queued', reason: 'no Decision on it yet' }
  if (decision.kind === 'ignore' || decision.kind === 'stop') return { ...head, state: 'refused', reason: reasonText(decision.reason) }
  if (decision.kind === 'unavailable') return { ...head, state: 'queued', reason: reasonText(decision.reason) }
  const ticket = ticketOf(store, trigger, decision)
  if (!ticket) return { ...head, state: 'unknown', reason: 'its Decision accepted a Ticket the Store does not hold' }
  const became: Became = { kind: 'ticket', id: ticket.id, title: ticket.title }
  return ticket.ended
    ? { ...head, state: 'ended', outcome: ticket.ended.outcome, ended_at: ticket.ended.at, ...ticket.ended.reason && { reason: ticket.ended.reason }, became }
    : { ...head, state: 'open', became }
}

/**
 * The newest occurrences of one item, or of every item, with what each became and how it ended. `agency` narrows to the items
 * of one agency, by its id.
 */
export function scheduledOutcomes(store: OutcomeStore, options: { item?: string; agency?: string; limit?: number; now?: () => Date } = {}): ScheduledOutcomes {
  const limit = options.limit ?? DEFAULT_LIMIT
  const rows = store.read.sourceTriggers(SOURCE, { ...options.item !== undefined && { item: options.item }, ...options.agency !== undefined && { agency: options.agency } }, limit + 1)
    .filter(isOccurrence)
  return { at: (options.now?.() ?? new Date()).toISOString(), ...options.item !== undefined && { item: options.item },
    occurrences: rows.slice(0, limit).map(trigger => outcomeOf(store, trigger)), more: rows.length > limit }
}
