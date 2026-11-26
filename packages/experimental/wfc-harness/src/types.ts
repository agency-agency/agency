/**
 * The contract between the harness and a workflow variant.
 *
 * A variant is anything that runs a Claude Code Workflow script (`export const meta = {...}` and a body with
 * top-level await and return, using `agent`, `parallel`, `pipeline`, `phase`, `log`, `args` and `workflow`). It
 * exports a `VariantRunner`. The harness hands it one script at a time with a fake agent backend and a journal
 * sink, and compares what comes back with the golden runs of the vendored interpreter.
 */

/** The options an `agent(prompt, opts)` call passes, as the script wrote them (plus what the runner adds). */
export interface WfcAgentOpts {
  readonly label?: string;
  readonly phase?: string;
  readonly schema?: Record<string, unknown>;
  readonly model?: string;
  readonly [k: string]: unknown;
}

/** One attempt at one `agent()` call, as a runner hands it to the backend. Only `prompt` and `opts` are read. */
export interface WfcCall {
  readonly prompt: string;
  readonly opts: WfcAgentOpts;
  /** The phase in force (opts.phase, else the last phase() title). Informational. */
  readonly phase?: string | undefined;
  /** The call's chained journal key, when the runner has computed it. Informational. */
  readonly key?: string;
  /** 1-based attempt number. Informational. */
  readonly attempt?: number;
}

/**
 * What the backend answers. Exactly one of `text` (no schema), `object` (schema given) or `error` (a terminal
 * failure: the call's value is null and its journal line is `failed`). The backend never throws.
 */
export interface WfcOutcome {
  readonly text?: string;
  readonly object?: unknown;
  readonly error?: string;
  readonly agentId?: string;
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number };
}

export interface WfcBackend {
  readonly name: string;
  run(call: WfcCall): Promise<WfcOutcome>;
}

/** Where a runner writes its journal: one object per `journal.jsonl` line, in the order it would write them. */
export interface WfcJournalSink {
  append(line: object): void;
}

/**
 * The interpreter modes and limits a fixture runs under (the extended fixtures f to i). Absent on the five core fixtures,
 * which run in Claude Code's defaults. A runner that ignores a field runs those fixtures in its defaults and is scored on
 * what that gives.
 */
export interface WfcRunModes {
  /** What a resume looks a call up by: the chained key along the longest unchanged prefix (default), or content identity. */
  readonly cacheIdentity?: "chain" | "content";
  /** What a resume does with a journaled terminal failure: run it again (default), or answer it as the same null. */
  readonly resumeFailures?: "retry" | "replay";
  /** The run's token ceiling (output tokens, what `budget.spent()` counts). None when absent. */
  readonly budgetTotal?: number;
}

export interface WfcRunRequest {
  /** The fixture id, e.g. `a-fanout`. */
  readonly fixture: string;
  /** The script's source text. */
  readonly script: string;
  /** The script's absolute path (for `workflow()` resolution and error messages). */
  readonly scriptPath: string;
  /** The script's `args`. */
  readonly args: unknown;
  readonly backend: WfcBackend;
  /** Resolves a nested `workflow(ref)` call to the child's source. Throws for an unknown ref. */
  readonly resolveWorkflow: (ref: string) => { readonly source: string; readonly path: string };
  readonly journal: WfcJournalSink;
  /**
   * Set when this run resumes an earlier one: the journal text written so far (`journal.jsonl` bytes). The runner
   * appends the resumed run's lines to the same sink, as Claude Code appends to the same file.
   */
  readonly resumeFrom?: string;
  /** A deterministic agent id minter. A runner may use its own ids: agentId is not compared. */
  readonly newAgentId: () => string;
  /** The modes and limits this fixture runs under (extended fixtures only). */
  readonly modes?: WfcRunModes;
  /**
   * Aborted by the harness to cancel the run (fixture i-cancel). The runner maps it onto its own cancellation and settles
   * with status `cancelled`. Present only on a run the harness cancels.
   */
  readonly signal?: AbortSignal;
}

export interface WfcRunOutcome {
  /** `cancelled`: the run stopped because `signal` aborted. */
  readonly status: "completed" | "failed" | "cancelled";
  /** The script's return value (JSON). */
  readonly result: unknown;
  readonly error?: string | undefined;
  /** The run's log lines (script `log()` lines and failure lines). Informational, not scored. */
  readonly logs?: readonly string[];
  /** Every `agent()` invocation in invocation order, cache hits included. Informational, used to write goldens. */
  readonly invocations?: readonly WfcInvocation[];
}

export interface WfcInvocation {
  readonly key: string;
  readonly label: string | undefined;
  /** What happened to the call: `done`, `null` (failed), `cached` (a resume hit) and so on. */
  readonly state: string;
}

export interface VariantRunner {
  readonly name: string;
  run(req: WfcRunRequest): Promise<WfcRunOutcome>;
}
