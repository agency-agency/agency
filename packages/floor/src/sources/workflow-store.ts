// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/workflow-store.ts
// Changed: a run may be on hold (`hold`, S1); a run records its default `recipe` (was `pair`); imports re-pointed; a run that ended takes no more journal lines (WK); a run keeps its token budget (L2).
/** The workflow Source's records in the Store: its runs, their journals line by line, and the scripts they were started with. */
import { family, KV } from '@factory-floor/store'
import { parseJournal, type JournalEvent, type JournalSink, type LoadedJournal } from '@factory-floor/workflow'
import type { SourceContext } from './host.ts'

/** One journal line, in the interpreter's journal format. */
export type JournalLine = JournalEvent
/** A `workflow()` child a run resolved: the script it read and the SHA-256 it is kept under, so a resumed run reads the same child. */
export interface NestedPin { path: string; sha256: string }
/**
 * A run on hold: no node of it starts until it is resumed; the nodes already running finish and are journaled. `by` is who held
 * it, `at` when, `after` the node (its label, else its name) the journal had last started then, and `reason` why, when given.
 * It lives on the run's record, not in the journal, so the journal's format is the interpreter's own and a restart keeps it.
 */
export interface RunHold { by: string; at: string; after?: string; reason?: string }
/**
 * A workflow run: the script it runs, by path and by the SHA-256 of the text it was started with; the directory each node runs
 * in; its arguments, default recipe and token budget; the trigger it was started for; how it ended; and `seq`, the journal lines written so far.
 */
export interface WorkflowRun {
  id: string
  name: string
  scriptPath: string
  scriptSha256: string
  cwd: string
  args?: unknown
  recipe?: string
  maxAgents?: number
  /** The run's token ceiling (the interpreter's `budgetTotal`), kept so a resumed run refuses what the first start refused. */
  budgetTotal?: number
  requestedBy?: string
  /** Present while the run is on hold; the run's `state` stays `running`, so the Tickets it started keep their mandate. */
  hold?: RunHold
  state: 'running' | 'completed' | 'failed'
  startedAt: string
  endedAt?: string
  result?: unknown
  error?: string
  seq: number
}
/** What the Store side of the workflow Source reads and writes through. */
export type WorkflowState = Pick<SourceContext, 'state' | 'atomic'>

const lineKey = (seq: number): string => String(seq).padStart(6, '0')
/** The keys of one run's journal, which share the run's prefix. */
const journalOf = (run: string) => family<JournalLine, [line: string]>(KV.workflow.journal(run, ''))

/**
 * The journal of one run in the Store: each line is its own `kv` record, written with the run's line count in one transaction,
 * so a stopped process keeps every line it wrote and a resumed run reads them back in order. Once `signal` aborts, or once the
 * run's record no longer runs, it writes nothing more.
 */
export class KvJournal implements JournalSink {
  constructor(private readonly store: WorkflowState, private readonly run: string, private readonly signal?: AbortSignal) {}
  append(event: JournalEvent): void {
    if (this.signal?.aborted) return
    this.store.atomic(() => {
      const run = this.store.state.get(KV.workflow.run(this.run))
      if (!run) throw new Error(`workflow: run ${this.run} has no record`)
      // A run that ended takes no more lines: an abort ends it in the Store before Cordis runs its fiber's disposers (WK).
      if (run.state !== 'running') return
      this.store.state.set(KV.workflow.journal(this.run, lineKey(run.seq)), event)
      this.store.state.set(KV.workflow.run(this.run), { ...run, seq: run.seq + 1 })
    })
  }
  /** The run's journal as the interpreter's text format: one JSON line per record, in the order they were written. */
  static text(store: WorkflowState, run: string): string {
    return store.state.keys(journalOf(run)).sort().map(name => `${JSON.stringify(store.state.get(name))}\n`).join('')
  }
  static load(store: WorkflowState, run: string): LoadedJournal { return parseJournal(KvJournal.text(store, run)) }
}
