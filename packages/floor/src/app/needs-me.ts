/**
 * What needs the floor's person, decided once and used everywhere: `agency view needs-me`, `agency status`, the web panel.
 * One predicate (plan S4 §3.4, the human gate of OpenRig's `gate-predicate` as a concept): a Ticket needs its person when its
 * worker reported blocked or failed and no person answered since (`waitsForPerson`), when it carries an open question
 * (`attention`), when its worker's terminal says it is blocked on a permission, a question or a login, or when the idle
 * nudges ran out without a report; and a Decision does when observe mode recorded that it would have accepted it, for a day.
 */
import { latestAssignment, waitsForPerson, type Decision, type Ticket } from '@factory-floor/core'
import { KV, type HcBinding, type Store } from '@factory-floor/store'

/** Why something needs the person. */
export type NeedsMeWhy = 'waitsForPerson' | 'attention' | 'blocked' | 'nudgesExhausted' | 'wouldAccept'
/** How long an observe-mode `would_accept` Decision asks for the person's look. */
export const WOULD_ACCEPT_MS = 24 * 3_600_000
/** Idle nudges a worker gets before it needs the person, unless the executor's `idleNudgeMax` says otherwise. */
export const IDLE_NUDGE_MAX = 2

export interface NeedsMeOptions {
  /** Milliseconds since the epoch; defaults to now. */
  now?: number
  /** The executor's `idleNudgeMax`: a running worker nudged this often without a report needs the person. */
  idleNudgeMax?: number
}

/** Why `ticket` needs its person, given the hc binding of its latest Assignment; empty when it does not. */
export function ticketNeedsMe(ticket: Ticket, binding: HcBinding | undefined, options: NeedsMeOptions = {}): NeedsMeWhy[] {
  if (ticket.ended) return []
  const why: NeedsMeWhy[] = []
  if (waitsForPerson(ticket)) why.push('waitsForPerson')
  if (ticket.attention) why.push('attention')
  if (binding?.state === 'running') {
    if (binding.lastStatus === 'blocked') why.push('blocked')
    if ((binding.nudges ?? 0) >= (options.idleNudgeMax ?? IDLE_NUDGE_MAX)) why.push('nudgesExhausted')
  }
  return why
}

/** Whether `decision` is an observe-mode `would_accept` that is less than a day old and nobody dismissed. */
export function decisionNeedsMe(decision: Decision, options: Pick<NeedsMeOptions, 'now'> = {}): boolean {
  const now = options.now ?? Date.now()
  return !decision.dismissed && decision.kind === 'ignore' && decision.audit?.would_accept === true
    && now - Date.parse(decision.at) < WOULD_ACCEPT_MS
}

/** One thing that needs the person. */
export type NeedsMeItem =
  | { kind: 'ticket'; id: string; title: string; why: NeedsMeWhy[]; question?: string; worker?: string; address?: string }
  | { kind: 'decision'; id: string; thread: string; at: string; why: ['wouldAccept']; title?: string }

/** The hc binding of `ticket`'s latest Assignment, when the hc executor launched one. */
export function latestBinding(store: Pick<Store, 'get'>, ticket: Ticket): HcBinding | undefined {
  const assignment = latestAssignment(ticket)
  return assignment ? store.get(KV.hc.binding(assignment.id)) : undefined
}

/** Everything that needs the person now: open Tickets newest first, then recent `would_accept` Decisions newest first. */
export function needsMe(store: Pick<Store, 'get' | 'tickets' | 'db'>, options: NeedsMeOptions = {}): NeedsMeItem[] {
  const now = options.now ?? Date.now()
  const tickets = store.tickets.open().flatMap((ticket): NeedsMeItem[] => {
    const binding = latestBinding(store, ticket)
    const why = ticketNeedsMe(ticket, binding, { ...options, now })
    if (!why.length) return []
    return [{ kind: 'ticket', id: ticket.id, title: ticket.title, why,
      ...ticket.attention ? { question: ticket.attention.question } : {},
      ...binding ? { worker: binding.name, ...binding.address ? { address: binding.address } : {} } : {} }]
  })
  const since = new Date(now - WOULD_ACCEPT_MS).toISOString()
  const rows = store.db.prepare(`SELECT value FROM decision WHERE value ->> '$.kind' = 'ignore' AND value ->> '$.at' > ?
    ORDER BY value ->> '$.at' DESC`).all(since) as { value: string }[]
  const decisions = rows.map(row => JSON.parse(row.value) as Decision).filter(decision => decisionNeedsMe(decision, { now }))
    .map((decision): NeedsMeItem => {
      const proposal = (decision.audit?.proposal ?? {}) as { title?: unknown }
      return { kind: 'decision', id: decision.id, thread: decision.threadKey, at: decision.at, why: ['wouldAccept'],
        ...typeof proposal.title === 'string' ? { title: proposal.title } : {} }
    })
  return [...tickets, ...decisions]
}
