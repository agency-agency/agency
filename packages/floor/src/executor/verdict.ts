// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/dshd.ts
// Changed: `verdictOf` reads an hc terminal (state, reason, exit code, labels, core id) instead of `dshd get`; the
// settlement of each verdict, its budget (agent or infrastructure, Substrate rule R3) and its summary are explicit here.
/**
 * How the floor reads the end of a worker's hc terminal: the verdict table (plan S4 §7.2). The normal end is the worker's
 * own report, which ends its Assignment before the terminal ends; a verdict settles only an Assignment that still runs.
 */
import type { HcBinding, HcVerdict } from '@factory-floor/store'
import { HC_END_REASONS, LABEL, type HcEndReason, type HcTerminal } from '@factory-floor/hc'
import { noAnswerSummary } from './summary.ts'

/** A terminal's state as the executor reads it: one of the ended verdicts, or still running or launching. */
export type Reading = HcVerdict | 'running'

/** What the verdict is read against: the core the floor follows now, and whether the floor itself stopped the worker. */
export interface VerdictContext {
  /** The id of the core the floor reaches now (`hello().core.id`). */
  core: string
  masterId: string
  assignmentId: string
  /** The floor stopped this worker (`hc-stop`), so a `killed` end is its own. */
  stopping: boolean
}

/** Ends whose cause is the host, the core or the holder: the worker did not fail its task. */
const CUT_REASONS = new Set(['holder_lost', 'stopped_by_restart', 'server_stop', 'host_shutdown'])

/**
 * The verdict of a bound worker from its terminal (undefined: hc does not know it). The core id comes first: on a core
 * that is not the binding's, an address names nothing of ours. Labels come next: a terminal of another floor or another
 * Assignment at our address is never ours.
 */
export function verdictOf(terminal: HcTerminal | undefined, binding: Pick<HcBinding, 'core'>, context: VerdictContext): Reading {
  if (binding.core !== context.core) return 'lost'
  if (!terminal) return 'lost'
  if (terminal.labels[LABEL.id] !== context.masterId || terminal.labels[LABEL.assignment] !== context.assignmentId) return 'superseded'
  const reason = terminal.reason ?? undefined
  if (terminal.state === 'live') {
    // A live terminal with a reason is a kept one whose program is pending or gone (hc `lost`/`restarted`).
    if (reason === 'spawn_pending') return 'launching'
    if (reason !== undefined && CUT_REASONS.has(reason)) return 'cut'
    if (reason === 'signaled' || reason === 'killed') return context.stopping ? 'stopped' : 'killed'
    return 'running'
  }
  if (reason === 'exited') return terminal.exit_code === 0 ? 'completed' : 'task-failed'
  if (reason === 'killed') return context.stopping ? 'stopped' : 'killed'
  if (reason === 'signaled') return context.stopping ? 'stopped' : 'killed'
  if (reason !== undefined && CUT_REASONS.has(reason)) return 'cut'
  if (reason === 'spawn_pending') return 'never-ran'
  // A finished terminal hc gave no reason for: its exit code still tells, else nobody can.
  if (terminal.exit_code !== null) return terminal.exit_code === 0 ? 'completed' : 'task-failed'
  return 'lost'
}

/** Which retry budget a verdict spends: the agent's (a failed report) or the infrastructure's (a relaunch), or none. */
export type Budget = 'agent' | 'infra' | 'none'

/** What the floor does with a verdict on the Assignment that still runs its Ticket. */
export type Settlement =
  /** The worker failed its task: a `failed` report, and the Ticket waits for a person (agent budget). */
  | { kind: 'report'; budget: 'agent'; summary: string }
  /** The host, the core or the holder took the worker: interrupt, so the floor relaunches it (infrastructure budget). */
  | { kind: 'interrupt'; budget: 'infra'; why: string }
  /** Nothing to tell the domain: the floor stopped the worker of an Assignment that already ended. */
  | { kind: 'none'; budget: 'none' }

/** Verdicts that spend the infrastructure budget. */
export const INFRA_VERDICTS: ReadonlySet<HcVerdict> = new Set<HcVerdict>(['cut', 'lost', 'never-ran', 'superseded'])

/** The facts of a terminal's end the binding records. */
export interface EndFacts { exitCode?: number; signal?: number; reason?: HcEndReason }

/** The end facts of a terminal, as its binding records them. */
export function endFacts(terminal: HcTerminal | undefined): EndFacts {
  if (!terminal) return {}
  return { ...terminal.exit_code !== null ? { exitCode: terminal.exit_code } : {}, ...terminal.signal !== null ? { signal: terminal.signal } : {},
    ...(HC_END_REASONS as readonly string[]).includes(terminal.reason ?? '') ? { reason: terminal.reason as HcEndReason } : {} }
}

/** The settlement of an ended verdict for worker `name`. */
export function settlementOf(verdict: HcVerdict, name: string, end: EndFacts = {}): Settlement {
  switch (verdict) {
    case 'stopped': return { kind: 'none', budget: 'none' }
    case 'completed': return { kind: 'report', budget: 'agent', summary: noAnswerSummary(name) }
    case 'task-failed': return { kind: 'report', budget: 'agent', summary: `Worker ${name} exited ${end.exitCode ?? 'with an error'} without a report.` }
    case 'killed': return { kind: 'report', budget: 'agent',
      summary: `Worker ${name} was killed${end.signal ? ` (signal ${end.signal})` : ''} by someone other than the floor, before it reported.` }
    case 'cut': return { kind: 'interrupt', budget: 'infra', why: `worker ${name} was cut (${end.reason ?? 'its holder went away'})` }
    case 'lost': return { kind: 'interrupt', budget: 'infra', why: `hc no longer knows worker ${name}` }
    case 'superseded': return { kind: 'interrupt', budget: 'infra', why: `the terminal at worker ${name}'s address is not this Assignment's` }
    case 'never-ran': return { kind: 'interrupt', budget: 'infra', why: `worker ${name} never started` }
    case 'launching': return { kind: 'interrupt', budget: 'infra', why: `worker ${name} is still launching` }
  }
}

/** The summary of a Ticket whose infrastructure budget ran out: it waits for a person, who retries once the cause is fixed. */
export const infraSummary = (count: number, last: string): string =>
  `The floor could not keep a worker running: ${count} infrastructure failure${count === 1 ? '' : 's'} in a row (the last: ${last}). `
  + 'No worker failed its task. Retry the ticket once the cause is fixed.'
