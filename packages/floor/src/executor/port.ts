// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/port.ts
// Changed: an explicit interface instead of a `Pick` of the in-process DshExecutor; `needsAccount` and `workerEnvironment` dropped.
import type { AssessmentOutcome, Assignment, Executor, Ticket } from '@factory-floor/core'
import type { ConwipAxis, WipCount } from '../conwip.ts'

/** One launch CONWIP holds: its Assignment and the cap that binds it (`heldBy` prints it as `held by cap <axis>:<subject> <cap>`). */
export interface ConwipHold { assignment: string; ticket?: string; axis: ConwipAxis; subject: string; cap: number }
/**
 * CONWIP as `agency status` shows it: the floor-wide cap, the slots in use, and the launches held back, oldest first; `wip`
 * is the work in process by recipe the gate counts, which `agency status --estate` reads.
 */
export interface ConwipStatus { max: number; used: number; held: ConwipHold[]; wip?: WipCount[] }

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
  /** Number of open Tickets whose worker holds a slot. */
  activeCount(): number
  /** The CONWIP caps, the slots in use and the held launches with their binding cap (control `status`). */
  conwip?(): ConwipStatus
  /**
   * The next Assignment of `ticketId` runs under `recipe`: a person's `ticket.retry --recipe` or `ticket.handoff`. The control
   * server calls it in the transaction that starts that Assignment, before `engine.retryTicket`.
   */
  reroute?(ticketId: string, recipe: string): void
}
