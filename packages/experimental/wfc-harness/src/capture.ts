/**
 * Drive one runner over one fixture and keep everything the scorer compares: each run's outcome, the backend calls
 * it made, and the journal bytes it wrote (with where each run's lines start and end).
 */
import { FakeBackend, type FakeBackendOptions, type FakeCallRecord } from "./fake-backend.ts";
import { loadScript, resolveFixtureWorkflow, type FixtureSpec } from "./fixtures.ts";
import type { VariantRunner, WfcInvocation } from "./types.ts";

/** A backend call as goldens keep it. */
export interface CapturedCall {
  readonly label: string;
  readonly promptHash: string;
  readonly prompt: string;
  readonly opts: Readonly<Record<string, unknown>>;
  readonly outcome: "answer" | "error";
}

export interface RunCapture {
  /** `crashed`: the runner threw, timed out or returned something unserializable. */
  readonly status: "completed" | "failed" | "crashed";
  readonly result: unknown;
  readonly error?: string;
  readonly logs: readonly string[];
  readonly invocations: readonly WfcInvocation[];
  readonly calls: readonly CapturedCall[];
  /** This run's journal lines are `journal.slice(from, to)` of the capture. */
  readonly journal: { readonly from: number; readonly to: number };
}

export interface FixtureCapture {
  readonly fixture: string;
  readonly runs: readonly RunCapture[];
  /** Every journal line, as JSON text, in the order written (seed lines first). */
  readonly journal: readonly string[];
}

export interface CaptureOptions {
  /** Per run. Default 30 s. */
  readonly timeoutMs?: number;
  /** Journal text already on disk: the first run then resumes from it. */
  readonly seedJournal?: string;
  /** How many runs (default: the fixture's). Every run after the first resumes from the journal so far. */
  readonly runs?: number;
  /** Backend options in place of the fixture's. */
  readonly backend?: FakeBackendOptions;
}

export const journalText = (lines: readonly string[]): string => lines.map((l) => `${l}\n`).join("");

const toCall = (c: FakeCallRecord): CapturedCall => ({ label: c.label, promptHash: c.promptHash, prompt: c.prompt, opts: c.opts, outcome: c.outcome });

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    timer.unref();
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

export async function captureFixture(runner: VariantRunner, spec: FixtureSpec, options: CaptureOptions = {}): Promise<FixtureCapture> {
  const { source, path } = loadScript(spec);
  const backend = new FakeBackend(options.backend ?? spec.backend);
  const journal: string[] = options.seedJournal === undefined ? [] : options.seedJournal.split("\n").filter((l) => l.trim());
  let agents = 0;
  const runs: RunCapture[] = [];
  const count = options.runs ?? spec.runs;
  for (let n = 1; n <= count; n++) {
    backend.startRun(n);
    const from = journal.length;
    const resumeFrom = journal.length > 0 ? journalText(journal) : undefined;
    let capture: Omit<RunCapture, "calls" | "journal">;
    // A run that timed out may keep writing: its late lines are dropped rather than mixed into the next run.
    let open = true;
    try {
      const out = await withTimeout(
        runner.run({
          fixture: spec.id,
          script: source,
          scriptPath: path,
          args: JSON.parse(JSON.stringify(spec.args)) as unknown,
          backend,
          resolveWorkflow: resolveFixtureWorkflow,
          journal: {
            append(line: object) {
              if (!open) return;
              const s = JSON.stringify(line);
              if (typeof s !== "string") throw new TypeError("journal line is not JSON-serializable");
              journal.push(s);
            },
          },
          ...(resumeFrom !== undefined && { resumeFrom }),
          newAgentId: () => `wfc-a${++agents}`,
        }),
        options.timeoutMs ?? 30_000,
        `${runner.name} on ${spec.id} run ${n}`,
      );
      capture = {
        status: out.status,
        result: JSON.parse(JSON.stringify(out.result ?? null)) as unknown,
        ...(out.error !== undefined && { error: out.error }),
        logs: [...(out.logs ?? [])],
        invocations: (out.invocations ?? []).map((i) => ({ key: i.key, label: i.label, state: i.state })),
      };
    } catch (e) {
      capture = { status: "crashed", result: undefined, error: e instanceof Error ? e.message : String(e), logs: [], invocations: [] };
    }
    open = false;
    runs.push({ ...capture, calls: backend.callsOf(n).map(toCall), journal: { from, to: journal.length } });
    if (capture.status === "crashed") break;
  }
  return { fixture: spec.id, runs, journal };
}
