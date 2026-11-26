// The idle-without-report ladder: OpenRig's wake ladder (its boot and stuck sweeps, a concept only, no code; see LINEAGE.md)
// as one executor effect, `hc-nudge`, that types a reminder into a worker idle without a report and never ends its Ticket.
/**
 * The idle-without-report ladder (plan S4 §3.5). A running worker whose terminal has said `idle` or `done` for
 * `idleNudgeSeconds` with no report that settles it gets one reminder typed into it; after `idleNudgeMax` reminders it
 * needs the person (`needs-me` reads `binding.nudges`). The floor never ends a Ticket for being idle.
 */
import { waitsForPerson, type Assignment, type Ticket } from '@factory-floor/core'
import type { HcBinding } from '@factory-floor/store'
import type { HcTerminal } from '@factory-floor/hc'

/** The reminder typed into an idle worker. */
export const IDLE_NUDGE = 'Reminder from the agency floor: this assignment has no report yet. If the work is done, or you are blocked, '
  + 'report it now with `agency report <state> <summary>` (ready, blocked, failed or dropped); if you are still working, carry on.'

/** Status words in which a worker sits between turns. */
const RESTING = new Set(['idle', 'done'])

/** Whether a terminal's status says its program rests between turns. */
export const resting = (terminal: Pick<HcTerminal, 'status'> | undefined): boolean => RESTING.has(terminal?.status?.state ?? '')

/**
 * Whether a worker is waiting for something a reminder cannot give: its report already asks a person (blocked, failed), a
 * question is open, or it reported that it waits. Only no report, or a `progress` one, leaves a worker to be reminded.
 */
export function settledByReport(ticket: Ticket, assignment: Pick<Assignment, 'report'>): boolean {
  if (waitsForPerson(ticket) || ticket.attention) return true
  const state = assignment.report?.state
  return state !== undefined && state !== 'progress'
}

/** What the nudge effect does now. */
export type NudgeStep =
  /** Type the reminder; `guard` is the `if` of the send (only `idle` can be guarded, `done` is sent unguarded). */
  | { action: 'nudge'; guard?: 'idle' }
  /** Look again at `at` (ms since the epoch). */
  | { action: 'wait'; at: number }
  /** Nothing more to do: the worker works, ended, reported, or ran out of reminders. */
  | { action: 'done'; why: 'not-running' | 'working' | 'reported' | 'exhausted' }

/** The next step of the nudge ladder for one bound worker. */
export function nudgeStep(input: {
  binding: Pick<HcBinding, 'state' | 'idleSince' | 'nudges'>
  terminal: Pick<HcTerminal, 'state' | 'status'> | undefined
  ticket: Ticket
  assignment: Pick<Assignment, 'report'>
  now: number
  idleNudgeSeconds: number
  idleNudgeMax: number
}): NudgeStep {
  const { binding, terminal, ticket, assignment, now } = input
  if (binding.state !== 'running' || terminal?.state !== 'live') return { action: 'done', why: 'not-running' }
  if (!resting(terminal) || binding.idleSince === undefined) return { action: 'done', why: 'working' }
  if (settledByReport(ticket, assignment)) return { action: 'done', why: 'reported' }
  if ((binding.nudges ?? 0) >= input.idleNudgeMax) return { action: 'done', why: 'exhausted' }
  const due = Date.parse(binding.idleSince) + input.idleNudgeSeconds * 1000
  if (now < due) return { action: 'wait', at: due }
  return terminal.status?.state === 'idle' ? { action: 'nudge', guard: 'idle' } : { action: 'nudge' }
}
