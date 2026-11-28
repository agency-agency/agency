/**
 * What the floor does, after it died and came back, with each live terminal of its own that carries an Assignment's labels
 * (`HcExecutor.strays`). Every such terminal ends in exactly one of four ways, and each says why in words a person can read:
 *
 * - `adopt`: a running binding of that Assignment names this terminal on this core. The watch already follows it.
 * - `leave`: the Assignment's launch is under way (its binding says `launching`); the launch adopts the terminal itself.
 * - `release`: the terminal is a standing worker, at rest, that lent itself to an Assignment which has ended, has no binding
 *   or is bound elsewhere; it is given back to its standing name, alive (`app/standing-loan.ts`).
 * - `fence`: no binding of this floor owns the terminal, its Assignment is bound to another terminal, or it is a standing
 *   worker still at work on such an Assignment. It is stopped, so a Ticket is never worked by two terminals nor after its
 *   end, and the stop is recorded on the Ticket with its reason.
 *
 * Nothing here looks at a count of workers, and nothing starts a replacement: a fenced terminal's Assignment is settled by its
 * own binding (adopted, cut and relaunched) exactly as before.
 */
import { LABEL, type HcTerminal } from '@factory-floor/hc'
import type { HcBinding, WorkerBinding } from '@factory-floor/store'
import { atWork } from '../app/standing-loan.ts'

export type StrayVerdict =
  | { kind: 'adopt' | 'leave'; reason: string }
  | { kind: 'release'; reason: string; standing: WorkerBinding }
  | { kind: 'fence'; reason: string }

export interface StrayFacts {
  /** The id of the core hc answers from now. */
  core: string
  /** The hc binding of the Assignment the terminal's labels name, if the store has one. */
  binding: HcBinding | undefined
  /** The standing worker bound to this terminal on this core, if any. */
  standing: WorkerBinding | undefined
}

/** What to do with `terminal`, a live worker of this floor that carries the label of Assignment `assignmentId`. */
export function judgeStray(terminal: Pick<HcTerminal, 'address' | 'labels' | 'status'>, assignmentId: string, facts: StrayFacts): StrayVerdict {
  const { binding, standing, core } = facts
  if (binding?.state === 'launching') return { kind: 'leave', reason: `Assignment ${assignmentId} is still launching and adopts it` }
  if (binding?.state === 'running' && binding.core === core && binding.address === terminal.address) {
    return { kind: 'adopt', reason: `Assignment ${assignmentId} runs in it` }
  }
  if (standing && terminal.labels[LABEL.worker] === standing.worker) {
    const was = binding === undefined ? 'has no binding' : binding.state === 'ended' ? `ended (${binding.ended?.verdict ?? 'ended'})` : `is bound to ${binding.address ?? binding.name}`
    if (atWork(terminal)) {
      return { kind: 'fence', reason: `the standing worker ${standing.worker} is still at work on Assignment ${assignmentId}, which ${was}: no binding of this floor owns that work` }
    }
    return { kind: 'release', standing, reason: `the standing worker ${standing.worker} still carried Assignment ${assignmentId}, which ${was}; it is its own again and runs on` }
  }
  if (binding === undefined) return { kind: 'fence', reason: `no binding of this floor owns Assignment ${assignmentId}, which its labels name` }
  if (binding.state === 'ended') {
    return { kind: 'fence', reason: `Assignment ${assignmentId}'s worker ended (${binding.ended?.verdict ?? 'ended'}); this terminal still carries its labels` }
  }
  return { kind: 'fence', reason: `Assignment ${assignmentId} is bound to terminal ${binding.address ?? binding.name}${binding.core === core ? '' : ` on core ${binding.core}`}; `
    + `this one carries the same labels, so the Ticket would be worked twice` }
}
