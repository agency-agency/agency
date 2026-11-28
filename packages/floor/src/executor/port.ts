// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/port.ts
// Changed: an explicit interface instead of a `Pick` of the in-process DshExecutor; `needsAccount` and `workerEnvironment` dropped; the status of the workers (running, held with why) instead of CONWIP's.
import type { AssessmentOutcome, Assignment, Executor, Ticket } from '@factory-floor/core'

/** One launch waiting, as `agency status` shows it: its Assignment, its Ticket and why it waits (hc is unreachable). */
export interface HeldLaunch { assignment: string; ticket: string; reason: string }
/** Work in process of one recipe: its running workers, launches under way and stops not yet recorded. A reading, never a limit. */
export interface WipCount { recipe: string; count: number }
/** What `agency status` shows of the workers: how many run, the launches waiting and why, and the work in process by recipe. */
export interface WorkersStatus { running: number; held: HeldLaunch[]; wip?: WipCount[] }

/** The Executor as the composition uses it: the core port plus preparing new Tickets and the host's lifecycle. F9's `HcExecutor` implements it. */
export interface ExecutorPort extends Executor {
  /**
   * Whether a running Assignment receives Inputs that arrive while it runs. An hc worker does (its terminal takes a guarded
   * send), so `deliver` queues a delivery; `false` would mean a worker reads only its brief.
   */
  readonly takesInput: boolean
  /** A newly accepted Ticket with its execution attributes (name, directory, assignment text); called inside the accept transaction. */
  prepare(ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: 'accept' }>): Ticket
  /** Registers the effect handlers and event listeners; called once before `resume`. */
  install(): void
  /** Reconciles open Tickets with the workers that still run after a start: adopt, relaunch, cut, sweep. */
  resume(): void
  /** Stops what this process runs for its workers; the workers themselves outlive it. */
  shutdown(): Promise<void>
  /** Releases listeners and timers; called after `shutdown`. */
  dispose(): void
  /** Number of open Tickets whose worker runs. */
  activeCount(): number
  /** The workers running, the launches held and why (control `status`). */
  workers?(): WorkersStatus
  /**
   * The next Assignment of `ticketId` runs under `recipe`: a person's `ticket.retry --recipe` or `ticket.handoff`. The control
   * server calls it in the transaction that starts that Assignment, before `engine.retryTicket`.
   */
  reroute?(ticketId: string, recipe: string): void
  /**
   * Queues the doorbell of `ticketId`: one line typed into its running worker's terminal, saying a message waits in its inbox
   * (`mailbox.ts`). Called in the transaction that keeps the message; an executor whose workers take no input has none.
   */
  ring?(ticketId: string): void
}
