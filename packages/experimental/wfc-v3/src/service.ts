/**
 * `ctx.wfcV3`: runs a workflow script as a stream of events. Every step of a run is recorded (pushed onto the run's
 * log and emitted on ctx, synchronously) and nothing else is written: the journal is a projection
 * (`projection.ts`), and the resume state is `fold()` of the events a run replays. The realm and the identity rules
 * come from `@factory-floor/workflow` (extractMeta, compileInRealm, chainKey, the validators); the resume rule is
 * the reference's longest unchanged prefix, read from the folded state instead of a parsed journal.
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import type { WfcAgentOpts, WfcBackend, WfcInvocation, WfcRunOutcome } from "@factory-floor/wfc-harness";
import {
  chainKey,
  compileInRealm,
  compileValidator,
  errorText,
  extractMeta,
  preflightSchema,
  Semaphore,
  type HostBridge,
  type WorkflowMeta,
} from "@factory-floor/workflow";
import { EVENT_NAMES, fold, type V3Event, type V3State } from "./events.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    wfcV3: WfcV3;
  }
}

export interface V3RunOptions {
  readonly run: string;
  readonly backend: WfcBackend;
  readonly args?: unknown;
  readonly scriptPath?: string;
  readonly resolveWorkflow?: (ref: string) => { readonly source: string; readonly path: string };
  /** Default `v3-a<n>`. */
  readonly newAgentId?: () => string;
  /** Default 8, at least 4. */
  readonly concurrency?: number;
  /** The earlier events of this run: the run resumes by replaying them. */
  readonly replay?: readonly V3Event[];
}

export const DEFAULT_CONCURRENCY = 8;
const MIN_CONCURRENCY = 4;
const MAX_ATTEMPTS = 3;
const MAX_ITEMS = 4096;

interface RunState {
  readonly options: V3RunOptions;
  readonly cache: V3State | undefined;
  readonly sem: Semaphore;
  readonly logs: string[];
  readonly invocations: { key: string; label: string | undefined; state: string }[];
  readonly newAgentId: () => string;
  readonly record: (e: V3Event) => void;
  lastKey: string;
  prefixBroken: boolean;
  count: number;
}

interface Scope {
  readonly meta: WorkflowMeta;
  readonly depth: number;
  currentPhase: string | undefined;
}

interface ScriptOutcome {
  readonly status: "completed" | "failed";
  readonly result: unknown;
  readonly error: string | undefined;
}

export class WfcV3 extends Service {
  private readonly logs = new Map<string, V3Event[]>();

  constructor(ctx: Context) {
    super(ctx, "wfcV3");
  }

  /** Every event of `run` this service recorded or replayed, in order. */
  log(run: string): readonly V3Event[] {
    return this.logs.get(run) ?? [];
  }

  private record(e: V3Event): void {
    const log = this.logs.get(e.run) ?? [];
    this.logs.set(e.run, log);
    log.push(e);
    // One emit per type, so each listener's argument has its exact event type.
    switch (e.type) {
      case "run-started":
        this.ctx.emit(EVENT_NAMES[e.type], e);
        break;
      case "node-admit":
        this.ctx.emit(EVENT_NAMES[e.type], e);
        break;
      case "node-result":
        this.ctx.emit(EVENT_NAMES[e.type], e);
        break;
      case "node-failed":
        this.ctx.emit(EVENT_NAMES[e.type], e);
        break;
      case "run-done":
        this.ctx.emit(EVENT_NAMES[e.type], e);
        break;
    }
  }

  async run(source: string, options: V3RunOptions): Promise<WfcRunOutcome> {
    const { run: id } = options;
    this.logs.set(id, [...(options.replay ?? [])]);
    let agents = 0;
    const run: RunState = {
      options,
      cache: options.replay === undefined ? undefined : fold(options.replay),
      sem: new Semaphore(Math.max(MIN_CONCURRENCY, options.concurrency ?? DEFAULT_CONCURRENCY)),
      logs: [],
      invocations: [],
      newAgentId: options.newAgentId ?? (() => `v3-a${++agents}`),
      record: (e) => this.record(e),
      lastKey: "",
      prefixBroken: false,
      count: 0,
    };
    run.record({ type: "run-started", run: id, resumed: options.replay !== undefined });
    let top: ScriptOutcome;
    try {
      top = await runScript(run, { meta: extractMeta(source).meta, depth: 0, currentPhase: undefined }, source, options.scriptPath ?? "workflow.js", options.args);
    } catch (e) {
      top = { status: "failed", result: null, error: errorText(e) };
    }
    run.record({ type: "run-done", run: id, status: top.status, result: top.result, ...(top.error !== undefined && { error: top.error }) });
    const invocations: WfcInvocation[] = run.invocations.map((i) => ({ ...i }));
    return { status: top.status, result: top.result, error: top.error, logs: [...run.logs], invocations };
  }
}

async function runScript(run: RunState, scope: Scope, source: string, path: string, args: unknown): Promise<ScriptOutcome> {
  try {
    const { body } = extractMeta(source);
    const compiled = compileInRealm(body, path, makeHost(run, scope));
    const result: unknown = JSON.parse(await compiled.run(args === undefined ? undefined : JSON.stringify(args)));
    return { status: "completed", result, error: undefined };
  } catch (e) {
    return { status: "failed", result: null, error: errorText(e) };
  }
}

function makeHost(run: RunState, scope: Scope): HostBridge {
  const o = run.options;
  const agent = async (prompt: unknown, optsJson: string | undefined): Promise<string> => {
    // Everything up to the first await runs synchronously at the call site: the key follows script order.
    if (typeof prompt !== "string") throw new TypeError("agent(prompt, opts): prompt must be a string");
    const opts = (optsJson === undefined ? {} : JSON.parse(optsJson)) as Record<string, unknown>;
    if (opts.schema !== undefined) preflightSchema(opts.schema);
    const phase = opts.phase !== undefined ? String(opts.phase) : scope.currentPhase;
    const label = opts.label === undefined || opts.label === null ? undefined : String(opts.label);
    const key = chainKey(run.lastKey, prompt, opts);
    const cache = run.cache;
    let hit = cache !== undefined && !run.prefixBroken && cache.results.has(key);
    let rejected = false;
    if (hit && opts.schema !== undefined && !compileValidator(opts.schema as object)(cache!.results.get(key)).ok) {
      hit = false;
      rejected = true;
    }
    if (cache !== undefined && !hit && !run.prefixBroken) {
      const inFlight = !rejected && (cache.started.get(key) ?? 0) > 0 && !cache.failed.has(key);
      if (!inFlight) run.prefixBroken = true;
    }
    const index = ++run.count;
    run.lastKey = key;
    const inv = { key, label, state: "queued" };
    run.invocations.push(inv);
    if (hit) {
      inv.state = "cached";
      return JSON.stringify(cache!.results.get(key) ?? null);
    }
    const model = (opts.model as string | undefined) ?? scope.meta.phases?.find((p) => p.title === phase)?.model;
    await run.sem.acquire();
    const agentId = run.newAgentId();
    const base = { run: o.run, index, key, agentId };
    run.record({ type: "node-admit", ...base, ...(label !== undefined && { label }), ...(phase !== undefined && { phase }) });
    let final: unknown = null;
    let failReason: string | undefined;
    try {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const outcome = await o.backend.run({ prompt, opts: { ...opts, ...(model !== undefined && { model }) } as WfcAgentOpts, phase, key, attempt });
        if (outcome.error !== undefined) {
          failReason = outcome.error;
          break;
        }
        if (opts.schema !== undefined) {
          const v = compileValidator(opts.schema as object)(outcome.object);
          if (outcome.object !== undefined && v.ok) {
            final = outcome.object;
            failReason = undefined;
            break;
          }
          failReason = outcome.object === undefined ? "no structured output" : `schema mismatch: ${v.ok ? "" : v.errors.join("; ")}`;
        } else if (typeof outcome.text === "string") {
          final = outcome.text;
          failReason = undefined;
          break;
        } else {
          failReason = "no text output";
        }
      }
    } catch (e) {
      run.sem.release();
      inv.state = "null";
      run.record({ type: "node-failed", ...base, error: (e as Error).message });
      throw e;
    }
    run.sem.release();
    if (failReason === undefined) {
      inv.state = "done";
      run.record({ type: "node-result", ...base, result: final });
      return JSON.stringify(final);
    }
    inv.state = "null";
    run.record({ type: "node-failed", ...base, error: failReason });
    run.logs.push(`[${label ?? `#${index}`}] failed: ${failReason}`);
    return "null";
  };

  return {
    agent,
    phase(title) {
      scope.currentPhase = title;
    },
    log(message) {
      run.logs.push(message);
    },
    itemNull() {},
    maxItems: () => MAX_ITEMS,
    budgetTotal: () => null,
    budgetSpent: () => 0,
    async workflow(ref, argsJson) {
      if (scope.depth >= 1) throw new Error("workflow(): nesting is limited to 1 level");
      if (o.resolveWorkflow === undefined) throw new Error(`workflow(): cannot resolve '${ref}' (no resolver)`);
      const src = o.resolveWorkflow(ref);
      const child = await runScript(
        run,
        { meta: extractMeta(src.source).meta, depth: scope.depth + 1, currentPhase: undefined },
        src.source,
        src.path,
        argsJson === undefined ? undefined : JSON.parse(argsJson),
      );
      if (child.status === "failed") throw new Error(`workflow(${ref}) failed: ${child.error}`);
      return JSON.stringify(child.result ?? null);
    },
  };
}
