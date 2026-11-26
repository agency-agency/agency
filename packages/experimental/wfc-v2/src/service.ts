/**
 * `ctx.wfcV2`: the vendored interpreter (`runWorkflow` from `@factory-floor/workflow`, unchanged) run as a Cordis
 * service. Cordis supplies the interpreter's two seams:
 * - Backend: every admitted call goes through the `wfc-v2/agent-launch` waterfall (the workflow-level analogue of the
 *   floor's `floor/worker-launch`) and ends in `ctx.wfcV2Executor.launch`. A listener may rewrite the call (a
 *   recipe, a model) and must call `next()`; one that does not vetoes the launch.
 * - Journal: every line goes into the store's kv under `V2KV.journal(run, seq)` and is emitted as `wfc-v2/journal`.
 *   A resume reads the run's lines back from the kv, so a run survives a restart of the service. V2 owns its own kv
 *   families (the `KV.workflow.*` ones belong to the floor's Workflow Source and carry its record types).
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import type {} from "@factory-floor/store/plugin";
import { family } from "@factory-floor/store";
import {
  parseJournal,
  runWorkflow,
  type AgentCall,
  type AgentOutcome,
  type Backend,
  type JournalEvent,
  type JournalSink,
  type RunResult,
} from "@factory-floor/workflow";
import type { WfcV2Executor } from "./executor.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    wfcV2: WfcV2;
    wfcV2Executor: WfcV2Executor;
  }
  interface Events {
    "wfc-v2/journal"(runId: string, line: object): void;
    "wfc-v2/agent-launch"(launch: V2Launch, next: () => Promise<AgentOutcome>): Promise<AgentOutcome>;
  }
}

/** What the launch waterfall passes from listener to listener; a listener may replace `call`. */
export interface V2Launch {
  readonly runId: string;
  call: AgentCall;
}

export interface V2RunOptions {
  readonly runId: string;
  readonly args?: unknown;
  readonly scriptPath?: string;
  readonly resolveWorkflow?: (ref: string) => { readonly source: string; readonly path: string };
  readonly newAgentId?: () => string;
  /** Default 8; at least 4 (no fixture is wider than 4, so nothing queues). */
  readonly concurrency?: number;
  /** Resume from the run's journal already in the kv. */
  readonly resume?: boolean;
}

/** The kv record of a finished run. */
export interface V2RunRecord {
  readonly runId: string;
  readonly status: "completed" | "failed";
  readonly error?: string;
  readonly lines: number;
}

export const DEFAULT_CONCURRENCY = 8;
const MIN_CONCURRENCY = 4;

/** V2's kv families: a run's journal lines by run and seq, and the record of each finished run. */
export const V2KV = {
  journal: family<JournalEvent, [run: string, seq: string]>("wfc-v2-journal:"),
  run: family<V2RunRecord, [run: string]>("wfc-v2-run:"),
};

/** The kv seq of a journal line: 1-based, zero-padded so that sorting the keys sorts the lines. */
export const seqOf = (n: number): string => String(n).padStart(8, "0");

export class WfcV2 extends Service {
  static inject = ["store", "wfcV2Executor"];

  constructor(ctx: Context) {
    super(ctx, "wfcV2");
  }

  /** The run's journal lines in the kv, in order. */
  journal(runId: string): JournalEvent[] {
    const store = this.ctx.store;
    return store.keys(`${V2KV.journal.prefix}${runId}:`).sort().map((k) => store.get<JournalEvent>(k)!);
  }

  async run(source: string, options: V2RunOptions): Promise<RunResult> {
    const { runId } = options;
    const store = this.ctx.store;
    const prior = this.journal(runId);
    let seq = prior.length;
    const resumeFrom =
      options.resume === true && prior.length > 0 ? parseJournal(prior.map((l) => `${JSON.stringify(l)}\n`).join("")) : undefined;
    const journal: JournalSink = {
      append: (line) => {
        store.set(V2KV.journal(runId, seqOf(++seq)), line);
        this.ctx.emit("wfc-v2/journal", runId, line);
      },
    };
    const backend: Backend = {
      name: "wfc-v2",
      run: (call) => {
        const launch: V2Launch = { runId, call };
        return this.ctx.waterfall("wfc-v2/agent-launch", launch, () => this.ctx.wfcV2Executor.launch(launch.call));
      },
    };
    const result = await runWorkflow(source, {
      backend,
      journal,
      args: options.args,
      concurrency: Math.max(MIN_CONCURRENCY, options.concurrency ?? DEFAULT_CONCURRENCY),
      runId,
      ...(options.scriptPath !== undefined && { scriptPath: options.scriptPath }),
      ...(options.resolveWorkflow !== undefined && { resolveWorkflow: (ref: string) => options.resolveWorkflow!(ref) }),
      ...(options.newAgentId !== undefined && { newAgentId: options.newAgentId }),
      ...(resumeFrom !== undefined && { resumeFrom }),
    });
    const record: V2RunRecord = { runId, status: result.status, ...(result.error !== undefined && { error: result.error }), lines: seq };
    store.set(V2KV.run(runId), record);
    return result;
  }
}
