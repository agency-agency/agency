// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/port.ts
// Changed: an explicit interface instead of a `Pick` of the in-process DshExecutor; `needsAccount` and `workerEnvironment` dropped.
import type { AssessmentOutcome, Assignment, Executor, Ticket } from '@factory-floor/core'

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
}
