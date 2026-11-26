/**
 * The one line a floor logs once it has started (OpenRig's boot sweep as a concept: report what the start found, never
 * advance state to report it). The executor's `resume` notes what it did with the workers it found (adopted, relaunched,
 * cut, swept); the rest is read from the Store as the start left it: workflow runs that resume, effects waiting by kind,
 * open Tickets, running Evals.
 */
import { KV, type Store } from '@factory-floor/store'

/** What the executor's `resume` did with the workers an earlier floor left. */
export interface ResumeCounts {
  /**
   * Running workers whose bindings were taken over and watched again. The count is made before hc is asked: one that went
   * away while the floor was down is cut by its first look afterwards, which the executor logs (`… was cut …`).
   */
  adopted: number
  /** Assignments launched again: never started, or interrupted and due again. */
  relaunched: number
  /** Workers found gone or lost, whose Assignments were interrupted. */
  cut: number
  /** Ended terminals removed. */
  swept: number
}
export const NO_RESUME: ResumeCounts = { adopted: 0, relaunched: 0, cut: 0, swept: 0 }

/** Everything the boot line says. */
export interface BootCounts extends ResumeCounts {
  /** Workflow runs in state `running`, which the workflow Source resumes. */
  runsResumed: number
  /** Waiting effects, by kind. */
  effectsDue: Record<string, number>
  openTickets: number
  runningEvals: number
}

/** Collects what the start's parts note, for the one boot line. */
export class BootSummary {
  private resumed: ResumeCounts = { ...NO_RESUME }
  /** Adds what a part of the start did; the executor's `resume` calls it. */
  note(counts: Partial<ResumeCounts>): void {
    for (const [name, value] of Object.entries(counts) as [keyof ResumeCounts, number][]) this.resumed[name] += value
  }
  /** The counts, the resume's and the Store's as it is now. */
  counts(store: Pick<Store, 'db' | 'keys' | 'get' | 'tickets' | 'threads'>): BootCounts {
    const runsResumed = store.keys(KV.workflow.run).filter(key => (store.get(key) as { state?: unknown } | undefined)?.state === 'running').length
    const rows = store.db.prepare('SELECT kind, COUNT(*) AS n FROM effect GROUP BY kind ORDER BY kind').all() as { kind: string; n: number }[]
    const effectsDue = Object.fromEntries(rows.map(row => [row.kind, Number(row.n)]))
    return { ...this.resumed, runsResumed, effectsDue, openTickets: store.tickets.open().length,
      runningEvals: store.threads.active().filter(thread => thread.evaluating).length }
  }
  /** The boot line: `boot adopted=… relaunched=… cut=… swept=… runs_resumed=… effects_due=kind:n,… open_tickets=… evals=…`. */
  line(store: Pick<Store, 'db' | 'keys' | 'get' | 'tickets' | 'threads'>): string { return bootLine(this.counts(store)) }
}

export function bootLine(counts: BootCounts): string {
  const due = Object.entries(counts.effectsDue).map(([kind, n]) => `${kind}:${n}`).join(',') || 'none'
  return `boot adopted=${counts.adopted} relaunched=${counts.relaunched} cut=${counts.cut} swept=${counts.swept}`
    + ` runs_resumed=${counts.runsResumed} effects_due=${due} open_tickets=${counts.openTickets} evals=${counts.runningEvals}`
}
