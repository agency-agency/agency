/**
 * What needs the floor's person, decided once and used everywhere: `agency view needs-me`, `agency status`, the web panel.
 * One predicate (plan S4 §3.4, the human gate of OpenRig's `gate-predicate` as a concept): a Ticket needs its person when its
 * worker reported blocked or failed and no person answered since (`waitsForPerson`), when it carries an open question
 * (`attention`), when its worker's terminal says it is blocked on a permission, a question or a login, or when the idle
 * nudges ran out without a report, or when a message left for its worker is not acknowledged (`mailWaiting`, `mailbox.ts`: the
 * person sees what the worker has not taken). No Decision needs the person: rules decide every request, and `agency view held` lists
 * what they turned away.
 */
import { latestAssignment, waitsForPerson, type Ticket } from '@factory-floor/core'
import { KV, type HcBinding, type Store } from '@factory-floor/store'
import { DEFAULT_TUNABLES } from '../executor/recipes.ts'
import { waiting } from '../mailbox.ts'

/** Why a Ticket needs the person. */
export type NeedsMeWhy = 'waitsForPerson' | 'attention' | 'blocked' | 'nudgesExhausted' | 'mailWaiting'

export interface NeedsMeOptions {
  /** Milliseconds since the epoch; defaults to now. */
  now?: number
  /** The executor's `idleNudgeMax` (default `DEFAULT_TUNABLES`'): a running worker nudged this often without a report needs the person. */
  idleNudgeMax?: number
  /** How many messages left for the Ticket's worker wait unacknowledged; `needsMe` reads it from the store. */
  mail?: number
}

/** Why `ticket` needs its person, given the hc binding of its latest Assignment; empty when it does not. */
export function ticketNeedsMe(ticket: Ticket, binding: HcBinding | undefined, options: NeedsMeOptions = {}): NeedsMeWhy[] {
  if (ticket.ended) return []
  const why: NeedsMeWhy[] = []
  if (waitsForPerson(ticket)) why.push('waitsForPerson')
  if (ticket.attention) why.push('attention')
  if (binding?.state === 'running') {
    if (binding.lastStatus === 'blocked') why.push('blocked')
    if ((binding.nudges ?? 0) >= (options.idleNudgeMax ?? DEFAULT_TUNABLES.idleNudgeMax)) why.push('nudgesExhausted')
  }
  if ((options.mail ?? 0) > 0) why.push('mailWaiting')
  return why
}

/** One Ticket that needs the person. */
export interface NeedsMeItem { kind: 'ticket'; id: string; title: string; why: NeedsMeWhy[]; question?: string; worker?: string; address?: string; mail?: number
  /** What the worker's blocked terminal asks (hc's own `kind` and `msg`), while it is blocked. */
  ask?: HcBinding['lastAsk'] }

/** The hc binding of `ticket`'s latest Assignment, when the hc executor launched one. */
export function latestBinding(store: Pick<Store, 'get'>, ticket: Ticket): HcBinding | undefined {
  const assignment = latestAssignment(ticket)
  return assignment ? store.get(KV.hc.binding(assignment.id)) : undefined
}

/** Every open Ticket that needs the person now. */
export function needsMe(store: Pick<Store, 'get' | 'tickets'>, options: NeedsMeOptions = {}): NeedsMeItem[] {
  return store.tickets.open().flatMap((ticket): NeedsMeItem[] => {
    const binding = latestBinding(store, ticket)
    const mail = waiting(store, ticket).length
    const why = ticketNeedsMe(ticket, binding, { ...options, mail })
    if (!why.length) return []
    return [{ kind: 'ticket', id: ticket.id, title: ticket.title, why, ...mail ? { mail } : {},
      ...ticket.attention ? { question: ticket.attention.question } : {},
      ...binding ? { worker: binding.name, ...binding.address ? { address: binding.address } : {} } : {},
      ...binding?.state === 'running' && binding.lastStatus === 'blocked' && binding.lastAsk ? { ask: binding.lastAsk } : {} }]
  })
}
