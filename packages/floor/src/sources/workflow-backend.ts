// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/workflow-backend.ts
// Changed: imports re-pointed (`isNoAnswer` from executor/summary.ts); node Tickets are admitted by the run, not by an assessor (doc lines); the waiter can drop one run's nodes; a settled node carries its workers' usage (N4); a Ticket that ended merged after a ready report answers as a completed one does (F); a call whose node has no Trigger yet waits while its run is on hold (S1).
/** The interpreter's Backend over the Engine: a call becomes a Trigger, and its answer is the result of the Ticket accepted from it. */
import { latestAssignment, threadKey, type Decision, type Ticket } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { retryableFailure, type AgentCall, type AgentOutcome, type Backend } from '@factory-floor/workflow'
import { isNoAnswer } from '../executor/summary.ts'
import type { TokenUsage } from '../executor/usage.ts'
import type { SourceContext } from './host.ts'
import type { WorkflowRun } from './workflow-store.ts'
import { nodeOf, nodeThread, nodeTrigger, nodeTriggerId, SOURCE } from './workflow-trigger.ts'

/** Every failure a node's Ticket gives starts with this, so a resumed run answers it from the journal as the same null. */
export const NODE_FAILURE = 'workflow node '
/** Whether a resumed run tries a journaled failure again: never a node's own, else as the interpreter decides. */
export const retriedOnResume = (reason: string): boolean => !reason.startsWith(NODE_FAILURE) && retryableFailure(reason)

const stripFence = (text: string): string => /^\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*$/.exec(text)?.[1] ?? text.trim()
/** A structured reply: one JSON value, inside one code fence at most; anything else is text, which the interpreter treats as no object. */
export function parseJsonReply(text: string): { object?: unknown; text?: string } {
  try { return { object: JSON.parse(stripFence(text)) } } catch { return { text } }
}
/**
 * What a node's Ticket answers once it settled, or undefined while it has not: the summary of its `ready` report, verbatim,
 * once it ended completed or merged (its worker reported ready, then the pull request it followed merged); no answer when
 * that summary only says the unit exited 0, which the interpreter, as for any empty answer, tries again while attempts remain
 * and otherwise journals as the node's null; or a failure once the Ticket ended otherwise (a pull request closed unmerged
 * included) or its worker reported failed or blocked.
 */
export function settle(ticket: Ticket | undefined, structured: boolean): AgentOutcome | undefined {
  if (!ticket) return undefined
  const report = latestAssignment(ticket)?.report
  const outcome = ticket.ended?.outcome
  if ((outcome === 'completed' || outcome === 'merged') && report?.state === 'ready') {
    if (isNoAnswer(report.summary)) return { agentId: ticket.id }
    return { ...structured ? parseJsonReply(report.summary) : { text: report.summary }, agentId: ticket.id }
  }
  const state = outcome ?? (report?.state === 'failed' || report?.state === 'blocked' ? report.state : undefined)
  if (state === undefined) return undefined
  return { error: `${NODE_FAILURE}${state}: ${(report?.summary ?? ticket.ended?.reason ?? '').slice(0, 500)}`, agentId: ticket.id }
}
type Tickets = Pick<SourceContext, 'threads' | 'tickets' | 'state' | 'triggers'>
/**
 * The Ticket accepted from `trigger`: the one it is pinned to, else the one among the Trigger's Thread subscriptions or, once
 * a person unsubscribed that Thread, among the open Tickets. The Ticket found is pinned, so it is still
 * found after an unsubscribe once it has ended.
 */
export function ticketOf(source: Pick<Tickets, 'threads' | 'tickets' | 'state'>, trigger: string, thread: string): Ticket | undefined {
  const pin = KV.workflow.ticket(trigger)
  const pinned = source.state.get(pin)
  const known = pinned === undefined ? undefined : source.tickets.get(pinned)
  if (known) return known
  const from = (ticket: Ticket | undefined): ticket is Ticket => ticket?.origin.triggerIds.includes(trigger) ?? false
  const subscribed = source.threads.get(thread)?.subscriptions ?? []
  const ticket = subscribed.map(id => source.tickets.get(id)).find(from) ?? source.tickets.open().find(from)
  if (ticket) source.state.set(pin, ticket.id)
  return ticket
}
/** Where a node's Trigger is while no Ticket was accepted from it. */
export type Untaken = 'offered' | 'held' | 'unavailable'
/**
 * Where a node's Trigger is while no Ticket was accepted from it: `offered` while it is queued for or in an Eval, `since` the
 * Eval that holds it started and, once its candidate was delivered, `delivered` then; `unavailable` once its Eval ended
 * without an assessment; else `held`, which the run's admission (a run that no longer runs) or a person decided. The last two
 * come with their Decision when the Store has it. Neither is offered again until the Trigger is requeued. A node of a running
 * run is accepted by the `node-admit` effect (`workflow-admission.ts`), so it stays offered only until that effect runs.
 */
export function untaken(source: Pick<Tickets, 'threads' | 'triggers'>, trigger: string, thread: string): {
  state: Untaken; decision?: Decision; since?: string; delivered?: string
} {
  const queue = source.threads.get(thread)
  const evaluating = queue?.evaluating
  if (evaluating?.triggerIds.includes(trigger)) {
    return { state: 'offered', since: evaluating.startedAt, ...evaluating.delivered !== undefined && { delivered: evaluating.delivered } }
  }
  if (queue?.pending.includes(trigger)) return { state: 'offered' }
  const decision = source.triggers.decision(trigger)
  return { state: decision?.kind === 'unavailable' ? 'unavailable' : 'held', ...decision && { decision } }
}
/**
 * A waiting node whose Trigger came to be held or unavailable, or offered `since` longer than the waiter's threshold in an Eval
 * whose candidate was not delivered, or left that state (`state` undefined) at the latest poll.
 */
export interface Waited { trigger: string; state?: 'held' | 'unavailable' | 'offered'; decision?: Decision; since?: string }

/**
 * Waits for the Tickets of nodes. A node settles at once when its Ticket ends, which `ended` hears from the Source kind's
 * `ticketEnded`. A worker's failed or blocked report ends nothing and no domain event tells of it, so one timer, every `pollMs`
 * as it reads at each poll, also reads each waiting node's Thread and its Ticket until it settles, and tells `observed` when a
 * waiting node comes to be held or unavailable, or offered for longer than `offeredMs` as it reads at each poll in one Eval
 * whose candidate was not delivered, or leaves that state. It never decides or expires anything. Once stopped, what still waits never settles, so a run parked at
 * stop writes nothing more and resumes from its journal.
 */
export class TicketWaiter {
  private readonly waiting = new Map<string, { thread: string; structured: boolean; settled: (outcome: AgentOutcome) => void; state?: Waited['state']; seen?: string }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  constructor(private readonly source: Tickets, private readonly pollMs: () => number, private readonly observed: (node: Waited) => void = () => {},
    private readonly offeredMs: () => number = () => Infinity) {}
  settled(trigger: string, thread: string, structured: boolean): Promise<AgentOutcome> {
    const now = settle(ticketOf(this.source, trigger, thread), structured)
    if (now) return Promise.resolve(now)
    return new Promise(settled => {
      if (this.stopped) return
      this.waiting.set(trigger, { thread, structured, settled })
      this.arm()
    })
  }
  /**
   * Settles each node that waits for `ticket`, the Ticket accepted from its Trigger, which has just ended. A node the latest poll
   * found held, unavailable or offered too long is told as leaving that state, as a poll would have told it.
   */
  ended(ticket: Ticket): void {
    const left: Waited[] = []
    for (const [trigger, item] of [...this.waiting]) {
      if (!ticket.origin.triggerIds.includes(trigger)) continue
      const outcome = settle(ticket, item.structured)
      if (!outcome) continue
      this.waiting.delete(trigger); item.settled(outcome)
      if (item.state) left.push({ trigger })
    }
    for (const node of left) this.observed(node)
  }
  /** How many nodes wait. */
  get size(): number { return this.waiting.size }
  /** How many waiting nodes were held, unavailable, or offered past the threshold, at the latest poll. */
  count(state: NonNullable<Waited['state']>): number { return [...this.waiting.values()].filter(item => item.state === state).length }
  stop(): void { this.stopped = true; clearTimeout(this.timer); this.timer = undefined; this.waiting.clear() }
  /** Stops waiting for the nodes whose Trigger ids start with `prefix`, such as one aborted run's: they never settle. */
  forget(prefix: string): void { for (const trigger of [...this.waiting.keys()]) if (trigger.startsWith(prefix)) this.waiting.delete(trigger) }
  private arm(): void {
    if (this.timer || this.stopped || !this.waiting.size) return
    this.timer = setTimeout(() => { this.timer = undefined; this.poll() }, this.pollMs())
  }
  private poll(): void {
    const changed: Waited[] = []
    for (const [trigger, item] of [...this.waiting]) {
      const ticket = ticketOf(this.source, trigger, item.thread)
      const outcome = settle(ticket, item.structured)
      if (outcome) { this.waiting.delete(trigger); item.settled(outcome) }
      const now = outcome || ticket ? undefined : untaken(this.source, trigger, item.thread)
      // Only an undelivered Eval waits without a deadline: a delivered one is being assessed, and expires on its own.
      const overdue = now?.since !== undefined && now.delivered === undefined && Date.now() - Date.parse(now.since) > this.offeredMs()
      const state = now?.state === 'offered' && !overdue ? undefined : now?.state
      // A node held again, or unavailable again, after a requeue the polls did not see is a new Decision, and one overdue in a
      // later Eval a new offer, so it is told again.
      const seen = state === 'offered' ? now?.since : state && now?.decision?.id
      if (state === item.state && seen === item.seen) continue
      item.state = state; item.seen = seen
      changed.push({ trigger, ...state && { state, ...now?.decision && { decision: now.decision }, ...now?.since !== undefined && { since: now.since } } })
    }
    for (const node of changed) this.observed(node)
    this.arm()
  }
}

/**
 * Runs each attempt of a call as a Trigger of the workflow Source. It never decides: the run's admission accepts the Trigger
 * through the `node-admit` effect, and the Ticket it accepts runs on the floor's Executor. A resumed call raises the same
 * Trigger, which the Engine answers `duplicate`, and waits for the Ticket it already has. While its run is on hold, a call that
 * has no Trigger yet waits, and so starts no node. Once the Ticket settled, `usage`
 * gives the tokens its workers used so far, which go on the outcome: the interpreter charges the run's budget its output
 * tokens (N4). With no `usage`, or none known, the outcome carries none and spends nothing.
 */
export class TicketBackend implements Backend {
  readonly name = 'ticket'
  constructor(private readonly host: { source: SourceContext; run: WorkflowRun; waiter: TicketWaiter; signal: AbortSignal
    usage?: (ticketId: string) => Promise<TokenUsage | undefined>
    /** The promise that settles when the run's hold is released, while it is on hold; else undefined. */
    held?: () => Promise<void> | undefined }) {}
  async run(call: AgentCall): Promise<AgentOutcome> {
    const { source, run, waiter, signal } = this.host
    // A stopped Source parks the call: it never answers, so its run writes nothing more and resumes from its journal.
    if (signal.aborted) return new Promise(() => {})
    const node = nodeOf(call)
    const thread = threadKey({ source: SOURCE, id: nodeThread(run.id, node) })
    // A run on hold starts no node: a call whose Trigger does not exist yet waits for the release. One that has its Trigger (it
    // started before the hold, or before a restart that kept the hold) goes on, so its result is journaled; the run's admission
    // holds it if it was not admitted yet.
    const raised = nodeTriggerId(run.id, node, call.attempt)
    for (let gate = this.host.held?.(); gate && !source.triggers.get(raised); gate = this.host.held?.()) {
      await gate
      if (signal.aborted) return new Promise(() => {})
    }
    // Made after the hold, so the Trigger is dated when the node was raised.
    const trigger = nodeTrigger(run, call)
    const received = await source.receive(trigger)
    // A filtered Trigger has no Thread: the Source was off when it arrived, now or before a resume.
    if (received === 'filtered' || !source.threads.get(thread)) {
      return { error: `${NODE_FAILURE}filtered: the workflow Source did not take the node in; it is off or uninstalled` }
    }
    const label = call.opts.label === undefined ? node : String(call.opts.label)
    // The Source may have stopped while the Trigger was received; a stopped Source writes nothing more for its runs.
    if (signal.aborted) return new Promise(() => {})
    source.threads.describe(thread, { label: `${run.name} · ${label}`, facts: { run: { label: { zh: '工作流运行', en: 'Workflow run' }, value: run.id } } })
    const outcome = await waiter.settled(trigger.id, thread, call.opts.schema !== undefined)
    const usage = outcome.agentId === undefined ? undefined : await this.host.usage?.(outcome.agentId)
    return usage ? { ...outcome, usage } : outcome
  }
}
