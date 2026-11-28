/**
 * What a scheduled item did: its recent occurrences, each with what it became (a Ticket or a workflow run) and how that ended.
 * It is a read over records the floor already keeps: the occurrence's Trigger, the Decisions on its Thread, the Ticket or the
 * run the Source noted for it. It writes nothing and keeps no cursor, so it cannot disagree with the Ticket or the run. The
 * clock and the item files are the heartbeat's; this answers what the floor made of the records it dropped. An accepted record
 * is not a finished run: `open` says it became something that has not ended.
 */
import { reasonText, threadKey, type Trigger } from '@factory-floor/core'
import { KV, type Store } from '@factory-floor/store'
import { OCCURRENCE_RUN, SOURCE, type ScheduledMeta } from './sources/scheduled.ts'

/**
 * Where an occurrence stands, the first that holds:
 * - `superseded`: a later due record of the same item was read with it, so it never ran;
 * - `open`: it became a Ticket or a run that has not ended;
 * - `ended`: it became a Ticket or a run that ended, with `outcome`;
 * - `refused`: the Source's scope or a Decision turned it away, with the reason;
 * - `queued`: nothing was made of it yet: no Decision, a Decision of `unavailable`, or a workflow request whose run has not started;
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
  /** The producer's namespace, which is the id of the agency the item belongs to. */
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
export type OutcomeStore = Pick<Store, 'get' | 'tickets' | 'decisions' | 'triggers' | 'read'>

export const DEFAULT_LIMIT = 20

/** The scheduled meta of a Trigger the Source made: one that names its occurrence and its item. */
function occurrenceMeta(trigger: Trigger | undefined): ScheduledMeta | undefined {
  const meta = trigger?.source === SOURCE ? trigger.meta as Partial<ScheduledMeta> : undefined
  return typeof meta?.occurrence === 'string' && typeof meta.item === 'string' ? meta as ScheduledMeta : undefined
}
/** An item as the Source tells items apart when it supersedes one record by another (`readInbox`). */
const itemOf = (meta: ScheduledMeta): string => JSON.stringify([meta.namespace, meta.cwd, meta.item])

/** The identity a workflow run carries of the occurrence that started it, for `workflow status`. */
export interface OccurrenceRef { occurrence: string; trigger_id: string; agency: string; item: string; kind: ScheduledMeta['kind']; due: string }
/** The occurrence a run was started for (`requestedBy` is its Trigger id), or undefined for a run a person or another Source started. */
export function occurrenceRef(store: { triggers: { get(id: string): Trigger | undefined } }, requestedBy: string | undefined): OccurrenceRef | undefined {
  const trigger = requestedBy === undefined ? undefined : store.triggers.get(requestedBy)
  const meta = occurrenceMeta(trigger)
  if (!trigger || !meta) return undefined
  return { occurrence: meta.occurrence, trigger_id: trigger.id, agency: meta.namespace, item: meta.item, kind: meta.kind, due: meta.due }
}

type Head = Omit<OccurrenceOutcome, 'state'>

/**
 * A workflow occurrence: the run the Source noted for it. Without one its record waits in the inbox to be tried again, unless
 * a later due record of its item (`later`) came, which the Source reads with it and starts in its place.
 */
function runOutcome(store: OutcomeStore, trigger: Trigger, meta: ScheduledMeta, head: Head, later: boolean): OccurrenceOutcome {
  const noted = store.get(OCCURRENCE_RUN(trigger.id))
  if (!noted) {
    return later && meta.kind === 'schedule' ? { ...head, state: 'superseded', reason: 'a later due record of the item came before its run started' }
      : { ...head, state: 'queued', reason: 'its workflow run has not started' }
  }
  const run = store.get(KV.workflow.run(noted.run))
  if (!run) return { ...head, state: 'unknown', reason: `the run ${noted.run} is not in the Store`, became: { kind: 'run', id: noted.run, name: meta.workflow!.script } }
  const became: Became = { kind: 'run', id: run.id, name: run.name }
  return run.state === 'running' ? { ...head, state: 'open', became }
    : { ...head, state: 'ended', outcome: run.state, ...run.endedAt && { ended_at: run.endedAt }, ...run.error && { reason: run.error }, became }
}

/**
 * An occurrence of work: the Ticket its first accept started, as the core reads what a Trigger started (`Evals.accepted`), so a
 * later Decision on the same Trigger, such as the ignore of a replay, does not hide it. Else where its newest Decision left it.
 */
function ticketOutcome(store: OutcomeStore, trigger: Trigger, head: Head): OccurrenceOutcome {
  const decisions = store.decisions.byThread(threadKey(trigger.threads[0]!)).filter(decision => decision.triggerIds.includes(trigger.id))
  const accepted = decisions.find(decision => decision.kind === 'accept' && decision.ticketId !== undefined)
  if (accepted) {
    const ticket = store.tickets.get(accepted.ticketId!)
    if (!ticket) return { ...head, state: 'unknown', reason: `its Decision accepted the Ticket ${accepted.ticketId!}, which is not in the Store` }
    const became: Became = { kind: 'ticket', id: ticket.id, title: ticket.title }
    return ticket.ended
      ? { ...head, state: 'ended', outcome: ticket.ended.outcome, ended_at: ticket.ended.at, ...ticket.ended.reason && { reason: ticket.ended.reason }, became }
      : { ...head, state: 'open', became }
  }
  const filtered = store.triggers.disposition(trigger.id)?.filtered
  if (filtered) return { ...head, state: 'refused', reason: reasonText(filtered) }
  const latest = decisions.at(-1)
  if (!latest) return { ...head, state: 'queued', reason: 'no Decision on it yet' }
  return { ...head, state: latest.kind === 'unavailable' ? 'queued' : 'refused', reason: reasonText(latest.reason) }
}

/** How one occurrence stands; `later` says a later due schedule record of its item is stored. */
function outcomeOf(store: OutcomeStore, trigger: Trigger, meta: ScheduledMeta, later: boolean): OccurrenceOutcome {
  const head: Head = { occurrence: meta.occurrence, trigger_id: trigger.id, agency: meta.namespace, item: meta.item, kind: meta.kind, due: meta.due,
    missed: meta.missed, ...meta.recipe !== undefined && { recipe: meta.recipe } }
  if (meta.superseded) return { ...head, state: 'superseded', reason: 'a later due record of the item was read with it' }
  // A workflow occurrence is filtered by the Source's scope on purpose, as no worker is asked for it: its run says how it went.
  return meta.workflow ? runOutcome(store, trigger, meta, head, later) : ticketOutcome(store, trigger, head)
}

/**
 * The newest occurrences of one item, or of every item, with what each became and how it ended. `agency` narrows to the items
 * of one agency, by its id (the producer's namespace).
 */
export function scheduledOutcomes(store: OutcomeStore, options: { item?: string; agency?: string; limit?: number; now?: () => Date } = {}): ScheduledOutcomes {
  const { item, agency, limit = DEFAULT_LIMIT } = options
  const { items, more } = store.read.triggers({ source: SOURCE, meta: { ...item !== undefined && { item }, ...agency !== undefined && { namespace: agency } } }, 0, limit)
  // Newest due first, so a later schedule record of an item is seen before the older ones it stands for.
  const scheduled = new Set<string>()
  const occurrences = items.flatMap(trigger => {
    const meta = occurrenceMeta(trigger)
    if (!meta) return []
    const outcome = outcomeOf(store, trigger, meta, scheduled.has(itemOf(meta)))
    if (meta.kind === 'schedule') scheduled.add(itemOf(meta))
    return [outcome]
  })
  return { at: (options.now?.() ?? new Date()).toISOString(), ...item !== undefined && { item }, occurrences, more }
}
