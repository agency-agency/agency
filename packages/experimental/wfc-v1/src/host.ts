/**
 * V1's script host: the vendored interpreter's realm and helpers (imported from @factory-floor/workflow), with every
 * agent() call run as a Cordis fiber.
 *
 * The realm owns parallel() and pipeline() and tags each agent call made synchronously inside one with its lane
 * ("/1:2" is combinator 1, item 2). The host turns every lane prefix into a GroupNode fiber, created the first time a
 * call arrives in it, under the group of the enclosing prefix; a nested workflow() child gets its own GroupNode under
 * the run fiber and its own lane map (lanes restart in every realm). The call itself is an AgentNode fiber under its
 * group. Keys, resume and journal lines follow the reference interpreter (interpreter.ts runScript): the chained key
 * is computed synchronously at invocation, and nothing between a backend answer and the script's continuation waits
 * for a macrotask (a call's fiber is disposed only after its value is handed back).
 */
import { Context, type Fiber } from "@deepseek-ai/cordis";
import {
  chainKey,
  compileInRealm,
  compileValidator,
  errorText,
  extractMeta,
  parseJournal,
  preflightSchema,
  Semaphore,
  type HostBridge,
  type LoadedJournal,
  type WorkflowMeta,
} from "@factory-floor/workflow";
import type { WfcBackend, WfcInvocation, WfcJournalSink, WfcRunOutcome } from "@factory-floor/wfc-harness";
import { AgentNode, GroupNode, RunNode } from "./nodes.ts";

export const DISPOSED = "wfc-v1: run disposed";
export const DEFAULT_CONCURRENCY = 8;
const MAX_ATTEMPTS = 3;
const MAX_ITEMS = 4096;

export type V1NodeKind = "run" | "group" | "agent";

export interface V1Options {
  readonly backend: WfcBackend;
  readonly args?: unknown;
  readonly scriptPath?: string;
  /** No journal when absent. */
  readonly journal?: WfcJournalSink;
  /** journal.jsonl text of the earlier run(s): calls the resume rule serves are not run again. */
  readonly resumeFrom?: string;
  readonly resolveWorkflow?: (ref: string) => { readonly source: string; readonly path: string };
  /** Default `v1-a<n>`. */
  readonly newAgentId?: () => string;
  /** Default 8, at least 4. */
  readonly concurrency?: number;
  /** The parent of the run fiber. Default: a fresh root Context, disposed when the run ends. */
  readonly ctx?: Context;
  /** Called from each node's apply. Path: "" for the run, the group path, `<group path>#<index>` for a call. */
  readonly onNode?: (kind: V1NodeKind, path: string) => void;
}

export interface V1Run {
  readonly fiber: Fiber;
  readonly done: Promise<WfcRunOutcome>;
}

interface Invocation {
  readonly key: string;
  readonly label: string | undefined;
  state: string;
}

interface RunState {
  readonly options: V1Options;
  readonly sem: Semaphore;
  readonly cache: LoadedJournal | undefined;
  readonly logs: string[];
  readonly invocations: Invocation[];
  readonly newAgentId: () => string;
  /** Rejects when the run fiber is disposed (a handler is attached at once). */
  readonly aborted: Promise<never>;
  abort: () => void;
  lastKey: string;
  prefixBroken: boolean;
  count: number;
  children: number;
  disposed: boolean;
}

/** One script (the top one or a nested child): its meta, phase, base fiber and lane groups. */
interface Scope {
  readonly meta: WorkflowMeta;
  readonly depth: number;
  /** The script's own fiber ctx: the run's, or the child's GroupNode. */
  readonly base: Promise<Context>;
  /** "" for the top script, `workflow:<ref>#<n>` for a child. */
  readonly prefix: string;
  readonly groups: Map<string, Promise<Context>>;
  currentPhase: string | undefined;
}

interface ScriptOutcome {
  readonly status: "completed" | "failed";
  readonly result: unknown;
  readonly error: string | undefined;
}

const disposedError = () => new Error(DISPOSED);

/** Plug a GroupNode under `parent` and resolve with its ctx once its apply has run. */
function plugGroup(run: RunState, parent: Promise<Context>, path: string): Promise<Context> {
  const group = parent.then(
    (ctx) =>
      new Promise<Context>((resolve, reject) => {
        if (run.disposed) return reject(disposedError());
        ctx.plugin(GroupNode, {
          path,
          bind: (c: Context) => {
            run.options.onNode?.("group", path);
            resolve(c);
          },
        });
      }),
  );
  return Promise.race([group, run.aborted]);
}

/** The group a call in `lane` belongs to, creating the groups of its prefixes on first use. */
function groupFor(run: RunState, scope: Scope, lane: string | undefined): { path: string; ctx: Promise<Context> } {
  let ctx = scope.base;
  let prefix = "";
  for (const segment of (lane ?? "").split("/").filter((s) => s !== "")) {
    prefix += `/${segment}`;
    let group = scope.groups.get(prefix);
    if (group === undefined) {
      group = plugGroup(run, ctx, `${scope.prefix}${prefix}`);
      scope.groups.set(prefix, group);
    }
    ctx = group;
  }
  return { path: `${scope.prefix}${prefix}`, ctx };
}

async function agentCall(run: RunState, scope: Scope, prompt: unknown, optsJson: string | undefined, lane: string | undefined): Promise<string> {
  // Everything up to the first await runs at the call site, so the chained key follows invocation order.
  if (run.disposed) throw disposedError();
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
    const inFlight = !rejected && (cache.started.get(key)?.length ?? 0) > 0 && !cache.failed.has(key);
    if (!inFlight) run.prefixBroken = true;
  }
  const index = ++run.count;
  run.lastKey = key;
  const invocation: Invocation = { key, label, state: hit ? "cached" : "queued" };
  run.invocations.push(invocation);
  if (hit) return JSON.stringify(cache!.results.get(key) ?? null);

  const model = (opts.model as string | undefined) ?? scope.meta.phases?.find((p) => p.title === phase)?.model;
  const group = groupFor(run, scope, lane);
  const parent = await group.ctx;
  if (run.disposed) throw disposedError();
  const path = `${group.path}#${index}`;
  const { options } = run;

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let holding = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      if (holding) {
        holding = false;
        run.sem.release();
      }
      finish();
    };
    const work = async () => {
      await run.sem.acquire();
      if (settled) return run.sem.release();
      holding = true;
      const agentId = run.newAgentId();
      options.journal?.append({ type: "started", key, agentId, ...(label !== undefined && { label }), ...(phase !== undefined && { phase }) });
      let value: unknown = null;
      let reason: string | undefined;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const outcome = await options.backend.run({ prompt, opts: { ...opts, ...(model !== undefined && { model }) }, phase, key, attempt });
        // Cancelled while the backend worked: its answer is dropped, and the call stays in flight in the journal.
        if (settled) return;
        if (outcome.error !== undefined) {
          reason = outcome.error;
          break;
        }
        if (opts.schema !== undefined) {
          const v = compileValidator(opts.schema as object)(outcome.object);
          if (outcome.object !== undefined && v.ok) {
            value = outcome.object;
            reason = undefined;
            break;
          }
          reason = outcome.object === undefined ? "no structured output" : `schema mismatch: ${v.ok ? "" : v.errors.join("; ")}`;
        } else if (typeof outcome.text === "string") {
          value = outcome.text;
          reason = undefined;
          break;
        } else {
          reason = "no text output";
        }
      }
      if (reason === undefined) {
        options.journal?.append({ type: "result", key, agentId, result: value });
        invocation.state = "done";
        settle(() => resolve(JSON.stringify(value)));
      } else {
        options.journal?.append({ type: "failed", key, agentId, error: reason });
        run.logs.push(`[${label ?? `#${index}`}] failed: ${reason}`);
        invocation.state = "null";
        settle(() => resolve("null"));
      }
      // The value is already on its way to the script; the call's fiber goes after it.
      void fiber.dispose();
    };
    const fiber: Fiber = parent.plugin(AgentNode, {
      path,
      start: () => {
        options.onNode?.("agent", path);
        work().catch((e: unknown) => settle(() => reject(e)));
      },
      cancel: () => settle(() => reject(disposedError())),
    });
  });
}

async function runScript(run: RunState, source: string, scriptPath: string | undefined, args: unknown, depth: number, base: Promise<Context>, prefix: string): Promise<ScriptOutcome> {
  try {
    const { meta, body } = extractMeta(source);
    const scope: Scope = { meta, depth, base, prefix, groups: new Map(), currentPhase: undefined };
    const host: HostBridge = {
      agent: (prompt, optsJson, lane) => agentCall(run, scope, prompt, optsJson, lane),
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
        if (depth >= 1) throw new Error("workflow(): nesting is limited to 1 level");
        const resolver = run.options.resolveWorkflow;
        if (resolver === undefined) throw new Error(`workflow(): cannot resolve '${ref}' (no resolver)`);
        const src = resolver(ref);
        const path = `workflow:${ref}#${++run.children}`;
        // The child starts at once (its first key is taken in invocation order); its fiber binds on the way.
        const child = await runScript(run, src.source, src.path, argsJson === undefined ? undefined : JSON.parse(argsJson), depth + 1, plugGroup(run, base, path), path);
        if (child.status === "failed") throw new Error(`workflow(${ref}) failed: ${child.error}`);
        return JSON.stringify(child.result ?? null);
      },
    };
    const compiled = compileInRealm(body, scriptPath ?? `${meta.name}.js`, host);
    const result: unknown = JSON.parse(await compiled.run(args === undefined ? undefined : JSON.stringify(args)));
    return { status: "completed", result, error: undefined };
  } catch (e) {
    return { status: "failed", result: null, error: errorText(e) };
  }
}

/** Plug the run fiber and start the script. The run is cancelled by disposing `fiber`. */
export function start(script: string, options: V1Options): V1Run {
  const ownRoot = options.ctx === undefined;
  const parent = options.ctx ?? new Context();
  let n = 0;
  let abort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(disposedError());
  });
  aborted.catch(() => {});
  const run: RunState = {
    options,
    sem: new Semaphore(Math.max(4, options.concurrency ?? DEFAULT_CONCURRENCY)),
    cache: options.resumeFrom === undefined ? undefined : parseJournal(options.resumeFrom),
    logs: [],
    invocations: [],
    newAgentId: options.newAgentId ?? (() => `v1-a${++n}`),
    aborted,
    abort,
    lastKey: "",
    prefixBroken: false,
    count: 0,
    children: 0,
    disposed: false,
  };
  let bind: (ctx: Context) => void = () => {};
  const runCtx = new Promise<Context>((resolve) => {
    bind = resolve;
  });
  options.journal?.append({ type: options.resumeFrom === undefined ? "launched" : "resumed" });
  const fiber: Fiber = parent.plugin(RunNode, {
    bind: (ctx: Context) => {
      options.onNode?.("run", "");
      bind(ctx);
    },
    disposed: () => {
      run.disposed = true;
      run.abort();
    },
  });
  const done = (async (): Promise<WfcRunOutcome> => {
    const top = await runScript(run, script, options.scriptPath, options.args, 0, Promise.race([runCtx, run.aborted]), "");
    const invocations: WfcInvocation[] = run.invocations.map((i) => ({ key: i.key, label: i.label, state: i.state }));
    const outcome: WfcRunOutcome = run.disposed
      ? { status: "failed", result: null, error: `Error: ${DISPOSED}`, logs: run.logs, invocations }
      : { status: top.status, result: top.result, error: top.error, logs: run.logs, invocations };
    if (!run.disposed) await fiber.dispose();
    if (ownRoot) await parent.fiber.dispose();
    return outcome;
  })();
  return { fiber, done };
}

/** Run a script to its outcome. */
export async function run(script: string, options: V1Options): Promise<WfcRunOutcome> {
  return start(script, options).done;
}
