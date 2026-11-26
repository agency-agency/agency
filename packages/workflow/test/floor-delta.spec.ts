// The factory-floor delta on the vendored interpreter (plan P2 F2, VENDORED.md): the `recipe` route with `pair` as
// its alias, no `tokens` for an unmeasured call, the `resumed` journal line, the stale maxAttempts line, the
// bounded validator cache, and (N1) one agentId per call across schema retries.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MockBackend, routeRecipe, type AgentCall, type AgentOutcome, type Backend } from "../src/backend.ts";
import { main } from "../src/cli.ts";
import { runWorkflow, type RunOptions } from "../src/interpreter.ts";
import { FileJournal, MemoryJournal, parseJournal, splitRuns, type JournalEvent, type RunEvent } from "../src/journal.ts";
import { compileValidator, LruMap, VALIDATOR_CACHE_CAP, validatorCache } from "../src/jsonschema.ts";
import { canonicalOpts, chainKey, contentHash } from "../src/key.ts";
import { wf } from "./helpers.ts";

/** A backend that answers every call with `answer(call)`, counting the calls it ran. */
const scripted = (answer: (call: AgentCall) => AgentOutcome): Backend & { calls: AgentCall[] } => {
  const calls: AgentCall[] = [];
  return { name: "scripted", calls, run: async (call) => (calls.push(call), answer(call)) };
};
const runOf = (body: string, opts: Partial<RunOptions> & Pick<RunOptions, "backend">) => runWorkflow(wf(body), { concurrency: 4, ...opts });
const lines = (j: MemoryJournal, type: JournalEvent["type"]) => j.events.filter((e) => e.type === type);

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "ff-workflow-"));
  dirs.push(d);
  return d;
};

describe("recipe, with pair as its alias", () => {
  it("recipe and pair change the cid and not the chain key", () => {
    const prev = chainKey("", "first", {});
    const base = chainKey(prev, "p", { model: "opus" });
    for (const route of [{ recipe: "claude-small" }, { recipe: "codex" }, { pair: "claude-small" }]) {
      expect(chainKey(prev, "p", { model: "opus", ...route })).toBe(base);
      expect(canonicalOpts({ model: "opus", ...route })).toBe(canonicalOpts({ model: "opus" }));
    }
    const none = contentHash("p", { model: "opus" });
    const cids = [{ recipe: "claude-small" }, { recipe: "codex" }, { pair: "claude-small" }].map((r) => contentHash("p", { model: "opus", ...r }));
    expect(new Set([none, ...cids]).size).toBe(4);
  });

  it("a call that names no route keeps Substrate's cid: sha256(prompt, NUL, canonical keyed opts)", () => {
    const substrate = createHash("sha256").update("p").update("\0").update(canonicalOpts({ model: "opus" })).digest("hex");
    expect(contentHash("p", { model: "opus" })).toBe(substrate);
  });

  it("routeRecipe reads recipe, else pair, and ignores what is not a non-empty string", () => {
    expect(routeRecipe({ recipe: "r", pair: "p" })).toBe("r");
    expect(routeRecipe({ pair: "p" })).toBe("p");
    expect(routeRecipe({ recipe: "", pair: "p" })).toBe("p");
    expect(routeRecipe({ recipe: 3 as unknown as string })).toBeUndefined();
    expect(routeRecipe({})).toBeUndefined();
  });

  it("the backend receives the script's recipe and pair unchanged", async () => {
    const backend = scripted(() => ({ text: "ok" }));
    await runOf(`await agent('a', { recipe: 'r1' }); await agent('b', { pair: 'p1' }); return 1`, { backend });
    expect(backend.calls.map((c) => routeRecipe(c.opts))).toEqual(["r1", "p1"]);
    expect(backend.calls.map((c) => [c.opts.recipe, c.opts.pair])).toEqual([["r1", undefined], [undefined, "p1"]]);
  });

  it("moving a node to another recipe keeps its resume hit: the chain key does not see the route", async () => {
    const script = (recipe: string) => `const a = await agent('a', { recipe: '${recipe}' }); return a`;
    const journal = new MemoryJournal();
    await runOf(script("r1"), { backend: scripted(() => ({ text: "A" })), journal });
    const backend = scripted(() => ({ text: "fresh" }));
    const again = new MemoryJournal();
    const r = await runOf(script("r2"), { backend, resumeFrom: parseJournal(journal.text()), journal: again, copyCachedToJournal: true });
    expect([r.result, backend.calls.length]).toEqual(["A", 0]);
    const [before] = lines(journal, "started") as { key: string; cid?: string }[];
    const [after] = lines(again, "started") as { key: string; cid?: string }[];
    expect(after!.key).toBe(before!.key);
    expect(after!.cid).not.toBe(before!.cid);
  });

  for (const name of ["recipe", "pair"]) {
    it(`under content identity, one prompt on two ${name}s keeps each its own result when their order changes`, async () => {
      const script = (x: string, y: string) =>
        `return await parallel([() => agent('p', { ${name}: '${x}' }), () => agent('p', { ${name}: '${y}' })])`;
      const journal = new MemoryJournal();
      const first = await runOf(script("r1", "r2"), { backend: scripted((c) => ({ text: `ran on ${routeRecipe(c.opts)}` })), journal, cacheIdentity: "content" });
      expect(first.result).toEqual(["ran on r1", "ran on r2"]);
      const backend = scripted(() => ({ text: "fresh" }));
      const swapped = await runOf(script("r2", "r1"), { backend, resumeFrom: parseJournal(journal.text()), cacheIdentity: "content" });
      expect(swapped.result).toEqual(["ran on r2", "ran on r1"]);
      expect(backend.calls).toHaveLength(0);
    });
  }
});

describe("an unmeasured call carries no tokens", () => {
  const SCRIPT = `const a = await agent('a', { label: 'a' }); const b = await agent('b', { label: 'b' }); const c = await agent('c', { label: 'c' }); return [a, b, c]`;
  /** 'a' is measured, 'b' answers with no usage, 'c' fails with no usage. */
  const mixed = () =>
    scripted((call) =>
      call.opts.label === "a" ? { text: "A", usage: { inputTokens: 5, outputTokens: 7 } } : call.opts.label === "b" ? { text: "B" } : { error: "boom" },
    );
  const tokensOf = (e: JournalEvent) => ("tokens" in e ? e.tokens : "absent");

  it("writes tokens on a measured call's line and none on an unmeasured one's, result or failed", async () => {
    const journal = new MemoryJournal();
    const r = await runOf(SCRIPT, { backend: mixed(), journal });
    expect(r.result).toEqual(["A", "B", null]);
    const terminal = journal.events.filter((e) => e.type === "result" || e.type === "failed");
    expect(terminal.map((e) => [e.type, tokensOf(e)])).toEqual([["result", 7], ["result", "absent"], ["failed", "absent"]]);
    expect(journal.text()).not.toMatch(/"tokens":0/);
    expect(r.calls.map((c) => c.tokens)).toEqual([7, undefined, undefined]);
    expect(r.totalTokens).toBe(7);
    const rows = (r.record.workflowProgress as Record<string, unknown>[]).filter((row) => row.type === "workflow_agent");
    expect(rows.map((row) => ("tokens" in row ? row.tokens : "absent"))).toEqual([7, "absent", "absent"]);
  });

  it("a backend that throws leaves an unmeasured failed line", async () => {
    const journal = new MemoryJournal();
    const backend: Backend = { name: "throws", run: async () => { throw new Error("runner threw: gone"); } };
    const r = await runOf(`return await agent('a')`, { backend, journal });
    expect(r.status).toBe("failed");
    expect(lines(journal, "failed").map(tokensOf)).toEqual(["absent"]);
  });

  it("an attempt that reports a count measures the call even when another attempt did not", async () => {
    let n = 0;
    const backend = scripted(() => (++n === 1 ? { object: { wrong: true } } : { object: { ok: true }, usage: { inputTokens: 1, outputTokens: 4 } }));
    const journal = new MemoryJournal();
    const schema = `{ type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } }, additionalProperties: false }`;
    const r = await runOf(`return await agent('a', { schema: ${schema} })`, { backend, journal });
    expect(r.result).toEqual({ ok: true });
    expect(lines(journal, "result").map(tokensOf)).toEqual([4]);
  });

  it("a resume that copies hits, or replays failures, copies tokens only where the journal had them", async () => {
    const journal = new MemoryJournal();
    await runOf(SCRIPT, { backend: mixed(), journal });
    const copy = new MemoryJournal();
    const backend = scripted(() => ({ text: "never" }));
    const r = await runOf(SCRIPT, { backend, resumeFrom: parseJournal(journal.text()), copyCachedToJournal: true, resumeFailures: "replay", journal: copy });
    expect(backend.calls).toHaveLength(0);
    expect(r.calls.map((c) => [c.state, c.tokens])).toEqual([["cached", 7], ["cached", undefined], ["null", undefined]]);
    const terminal = copy.events.filter((e) => e.type === "result" || e.type === "failed");
    expect(terminal.map((e) => [e.type, tokensOf(e)])).toEqual([["result", 7], ["result", "absent"], ["failed", "absent"]]);
  });
});

describe("the resumed line", () => {
  it("a resumed run's journal has one launched and one resumed line and decodes with no skipped line", async () => {
    const path = join(tmp(), "journal.jsonl");
    const SCRIPT = `const a = await agent('a', { label: 'a' }); const b = await agent('b', { label: 'b' }); return [a, b]`;
    const failing = scripted((call) => (call.opts.label === "b" ? { error: "capacity refused" } : { text: "A", usage: { inputTokens: 1, outputTokens: 2 } }));
    const first = await runOf(SCRIPT, { backend: failing, journal: new FileJournal(path) });
    expect(first.result).toEqual(["A", null]);
    const healed = scripted(() => ({ text: "B", usage: { inputTokens: 1, outputTokens: 3 } }));
    const second = await runOf(SCRIPT, { backend: healed, journal: new FileJournal(path), resumeFrom: parseJournal(readFileSync(path, "utf8")) });
    expect(second.result).toEqual(["A", "B"]);
    expect(healed.calls).toHaveLength(1);

    const text = readFileSync(path, "utf8");
    const types = text.trim().split("\n").map((l) => (JSON.parse(l) as { type: string }).type);
    expect(types).toEqual(["launched", "started", "result", "started", "failed", "resumed", "started", "result"]);
    const loaded = parseJournal(text);
    expect(loaded.skippedLines).toBe(0);
    expect(loaded.events.filter((e) => e.type === "launched")).toHaveLength(1);
    expect(loaded.events.filter((e) => e.type === "resumed")).toHaveLength(1);
    expect(loaded.tokensSpent).toBe(5);
    const runs = splitRuns(text);
    expect(runs).toHaveLength(2);
    expect(runs[1]!.split("\n")[0]).toBe(`{"type":"resumed"}`);
  });

  it("a fully cached resume writes the resumed line alone, and splitRuns keeps it as its own run", async () => {
    const SCRIPT = `return await agent('a')`;
    const journal = new MemoryJournal();
    await runOf(SCRIPT, { backend: new MockBackend({ latency: () => 0 }), journal });
    await runOf(SCRIPT, { backend: scripted(() => ({ text: "never" })), resumeFrom: parseJournal(journal.text()), journal });
    expect(journal.events.map((e) => e.type)).toEqual(["launched", "started", "result", "resumed"]);
    expect(splitRuns(journal.text()).at(-1)).toBe(`{"type":"resumed"}\n`);
  });

  it("splitRuns opens a run at a resumed line even where neither harness signal fires", () => {
    // Two runs whose second starts with a new key and a new label after a clean stop: invisible without the line.
    const k = (n: number) => `v2:${String(n).repeat(64).slice(0, 64)}`;
    const text = [
      `{"type":"launched"}`,
      `{"type":"started","key":"${k(1)}","agentId":"x","label":"one"}`,
      `{"type":"result","key":"${k(1)}","agentId":"x","result":"1"}`,
      `{"type":"resumed"}`,
      `{"type":"started","key":"${k(2)}","agentId":"y","label":"two"}`,
      `{"type":"result","key":"${k(2)}","agentId":"y","result":"2"}`,
    ].join("\n");
    expect(splitRuns(text)).toHaveLength(2);
    expect(splitRuns(text.replace(`{"type":"resumed"}\n`, ""))).toHaveLength(1);
  });

  it("the naive-run CLI replays a recording that holds a resumed run", async () => {
    const dir = tmp();
    const script = join(dir, "two.js");
    writeFileSync(script, wf(`const a = await agent('A', { label: 'A' }); const b = await agent('B', { label: 'B' }); return { a, b }`));
    const rec = join(dir, "rec");
    expect((await main([script, "--backend", "mock", "--journal", rec])).code).toBe(0);
    expect((await main([script, "--backend", "mock", "--journal", rec])).code).toBe(0); // a fully cached resume
    const recorded = join(rec, "journal.jsonl");
    expect(readFileSync(recorded, "utf8").trim().split("\n").at(-1)).toBe(`{"type":"resumed"}`);
    const out = await main([script, "--backend", "replay", "--replay", recorded, "--journal", join(dir, "replayed")]);
    expect(out.code).toBe(0);
    expect(JSON.parse(out.out)).toMatchObject({ recordedRuns: 2, divergences: 0 });
    // The replay journals what the recording did, line type for line type (agent ids are minted anew).
    const typesOf = (path: string) => readFileSync(path, "utf8").trim().split("\n").map((l) => (JSON.parse(l) as { type: string }).type);
    expect(typesOf(join(dir, "replayed", "journal.jsonl"))).toEqual(typesOf(recorded));
  });
});

describe("maxAttempts", () => {
  it("retries an empty answer up to maxAttempts but never a backend error", async () => {
    const empty = scripted(() => ({}));
    const r1 = await runOf(`return await agent('a')`, { backend: empty, maxAttempts: 3 });
    expect([r1.result, empty.calls.length]).toEqual([null, 3]);
    const erroring = scripted(() => ({ error: "boom" }));
    const r2 = await runOf(`return await agent('a')`, { backend: erroring, maxAttempts: 3 });
    expect([r2.result, erroring.calls.length]).toEqual([null, 1]);
  });
});

describe("one agentId per call, kept across schema retries (N1)", () => {
  const SCHEMA = `{ type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } }, additionalProperties: false }`;
  const SCRIPT = `const heals = await agent('h', { label: 'heals', schema: ${SCHEMA} }); const never = await agent('n', { label: 'never', schema: ${SCHEMA} }); return [heals, never]`;

  it("a retried call's result or failed line, its record row and every attempt's agent_started name the id of its started line", async () => {
    let healsSeen = 0;
    const backend = scripted((call) => (call.opts.label === "heals" && ++healsSeen > 1 ? { object: { ok: true } } : { object: { wrong: true } }));
    let minted = 0;
    const journal = new MemoryJournal();
    const events: RunEvent[] = [];
    const r = await runOf(SCRIPT, { backend, journal, maxAttempts: 3, newAgentId: () => `id${++minted}`, events: { emit: (e) => events.push(e) } });
    expect(r.result).toEqual([{ ok: true }, null]);
    expect(backend.calls.map((c) => [c.opts.label, c.attempt])).toEqual([["heals", 1], ["heals", 2], ["never", 1], ["never", 2], ["never", 3]]);
    expect(minted).toBe(2);
    expect(journal.events.filter((e) => e.type !== "launched").map((e) => [e.type, "agentId" in e ? e.agentId : undefined])).toEqual([
      ["started", "id1"], ["result", "id1"], ["started", "id2"], ["failed", "id2"],
    ]);
    expect(r.calls.map((c) => c.agentId)).toEqual(["id1", "id2"]);
    const started = events.filter((e): e is Extract<RunEvent, { type: "agent_started" }> => e.type === "agent_started");
    expect(started.map((e) => [e.agentId, e.attempt])).toEqual([["id1", 1], ["id1", 2], ["id2", 1], ["id2", 2], ["id2", 3]]);
    const rows = (r.record.workflowProgress as Record<string, unknown>[]).filter((row) => row.type === "workflow_agent");
    expect(rows.map((row) => [row.agentId, row.attempt])).toEqual([["id1", 2], ["id2", 3]]);
  });

  it("a newAgentId that throws fails that call and releases its slot (FXK: the mint sits inside the try)", async () => {
    let minted = 0;
    const journal = new MemoryJournal();
    const newAgentId = () => { if (++minted === 1) throw new Error("no id"); return `id${minted}`; };
    // concurrency 1: a leaked slot would leave the second call waiting for ever
    const r = await runOf(`let a = 'none'; try { a = await agent('a', { label: 'a' }) } catch (e) { a = 'threw' } return [a, await agent('b', { label: 'b' })]`, { backend: scripted(() => ({ text: "B" })), journal, concurrency: 1, newAgentId });
    expect(r.result).toEqual(["threw", "B"]);
    expect(journal.events.filter((e) => e.type !== "launched").map((e) => [e.type, "agentId" in e ? e.agentId : undefined])).toEqual([
      ["failed", ""], ["started", "id2"], ["result", "id2"],
    ]);
  });
});

describe("the validator cache is bounded", () => {
  it("LruMap keeps at most cap entries and evicts the least recently used", () => {
    const m = new LruMap<string, number>(3);
    m.set("a", 1);
    m.set("b", 2);
    m.set("c", 3);
    expect(m.get("a")).toBe(1); // a is now the most recent
    m.set("d", 4); // evicts b
    expect([m.size, m.get("b"), m.get("a"), m.get("c"), m.get("d")]).toEqual([3, undefined, 1, 3, 4]);
    m.set("a", 10); // an overwrite does not grow it
    expect(m.size).toBe(3);
    expect(() => new LruMap(0)).toThrow(RangeError);
  });

  it("compileValidator never holds more than VALIDATOR_CACHE_CAP validators, and keeps a hot one", () => {
    const schema = (n: number) => ({ type: "object", properties: { [`p${n}`]: { type: "string" } } });
    const hot = compileValidator({ type: "object", properties: { hot: { type: "number" } } });
    for (let n = 0; n < VALIDATOR_CACHE_CAP + 8; n++) {
      compileValidator(schema(n));
      expect(compileValidator({ type: "object", properties: { hot: { type: "number" } } })).toBe(hot);
      expect(validatorCache.size).toBeLessThanOrEqual(VALIDATOR_CACHE_CAP);
    }
    expect(validatorCache.size).toBe(VALIDATOR_CACHE_CAP);
    const cold = compileValidator(schema(0)); // evicted long ago: compiled again, and still correct
    expect(cold({ p0: "x" })).toEqual({ ok: true });
    expect(cold({ p0: 1 }).ok).toBe(false);
  }, 30_000); // about 70 ajv compiles: well under a second alone, slower beside other spec files
});
