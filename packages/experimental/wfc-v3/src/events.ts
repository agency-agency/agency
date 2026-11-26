/**
 * V3's event model. A run is a stream of events emitted on the Cordis context; the journal is a projection of it
 * (`projectLine`), the resume state is a fold of it (`fold`), and a Claude Code journal is turned back into events by
 * inverting the projection (`eventsFromJournal`). Everything here is pure: no Cordis at runtime, no I/O.
 */

export type V3Event =
  | { readonly type: "run-started"; readonly run: string; readonly resumed: boolean }
  | { readonly type: "node-admit"; readonly run: string; readonly index: number; readonly key: string; readonly agentId: string; readonly label?: string; readonly phase?: string }
  | { readonly type: "node-result"; readonly run: string; readonly index: number; readonly key: string; readonly agentId: string; readonly result: unknown }
  | { readonly type: "node-failed"; readonly run: string; readonly index: number; readonly key: string; readonly agentId: string; readonly error: string }
  | { readonly type: "run-done"; readonly run: string; readonly status: "completed" | "failed"; readonly result: unknown; readonly error?: string };

export type V3EventOf<T extends V3Event["type"]> = Extract<V3Event, { type: T }>;

declare module "@deepseek-ai/cordis" {
  interface Events {
    "wfc-v3/started"(e: V3EventOf<"run-started">): void;
    "wfc-v3/node-admit"(e: V3EventOf<"node-admit">): void;
    "wfc-v3/node-result"(e: V3EventOf<"node-result">): void;
    "wfc-v3/node-failed"(e: V3EventOf<"node-failed">): void;
    "wfc-v3/done"(e: V3EventOf<"run-done">): void;
  }
}

/** The Cordis event name each event type is emitted under. */
export const EVENT_NAMES = {
  "run-started": "wfc-v3/started",
  "node-admit": "wfc-v3/node-admit",
  "node-result": "wfc-v3/node-result",
  "node-failed": "wfc-v3/node-failed",
  "run-done": "wfc-v3/done",
} as const;

/** The journal.jsonl line of an event; `run-done` has none. */
export function projectLine(e: V3Event): object | undefined {
  switch (e.type) {
    case "run-started":
      return { type: e.resumed ? "resumed" : "launched" };
    case "node-admit":
      return { type: "started", key: e.key, agentId: e.agentId, ...(e.label !== undefined && { label: e.label }), ...(e.phase !== undefined && { phase: e.phase }) };
    case "node-result":
      return { type: "result", key: e.key, agentId: e.agentId, result: e.result };
    case "node-failed":
      return { type: "failed", key: e.key, agentId: e.agentId, error: e.error };
    case "run-done":
      return undefined;
  }
}

const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * The events a journal.jsonl text stands for: the inverse of `projectLine` for the line types it knows. A started
 * line's index is its order among the started lines (from 1); a terminal line takes the index of the last start of
 * its key. Blank, unparseable and unknown lines are skipped, as Claude Code's reader skips them.
 */
export function eventsFromJournal(journal: string, run: string): V3Event[] {
  const events: V3Event[] = [];
  const lastIndex = new Map<string, number>();
  let starts = 0;
  for (const raw of journal.split("\n")) {
    if (raw.trim() === "") continue;
    let line: Record<string, unknown>;
    try {
      const v: unknown = JSON.parse(raw);
      if (v === null || typeof v !== "object" || Array.isArray(v)) continue;
      line = v as Record<string, unknown>;
    } catch {
      continue;
    }
    const key = text(line.key);
    const agentId = text(line.agentId) ?? "";
    switch (line.type) {
      case "launched":
      case "resumed":
        events.push({ type: "run-started", run, resumed: line.type === "resumed" });
        break;
      case "started": {
        if (key === undefined) break;
        const index = ++starts;
        lastIndex.set(key, index);
        const label = text(line.label);
        const phase = text(line.phase);
        events.push({ type: "node-admit", run, index, key, agentId, ...(label !== undefined && { label }), ...(phase !== undefined && { phase }) });
        break;
      }
      case "result":
        if (key === undefined) break;
        events.push({ type: "node-result", run, index: lastIndex.get(key) ?? 0, key, agentId, result: line.result });
        break;
      case "failed":
        if (key === undefined) break;
        events.push({ type: "node-failed", run, index: lastIndex.get(key) ?? 0, key, agentId, error: text(line.error) ?? "journal: failed" });
        break;
    }
  }
  return events;
}

/** What a resume reads: results by key, how often each key was admitted, and the keys that failed. */
export interface V3State {
  readonly results: ReadonlyMap<string, unknown>;
  readonly started: ReadonlyMap<string, number>;
  readonly failed: ReadonlySet<string>;
}

export function fold(events: readonly V3Event[]): V3State {
  const results = new Map<string, unknown>();
  const started = new Map<string, number>();
  const failed = new Set<string>();
  for (const e of events) {
    if (e.type === "node-admit") started.set(e.key, (started.get(e.key) ?? 0) + 1);
    else if (e.type === "node-result") results.set(e.key, e.result);
    else if (e.type === "node-failed") failed.add(e.key);
  }
  return { results, started, failed };
}
