import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseJournal, runWorkflow } from "@factory-floor/workflow";
import { describe, expect, it, vi } from "vitest";
import { scoreTable, wfcAccept, type AcceptReport } from "../src/accept.ts";
import { captureFixture, journalText } from "../src/capture.ts";
import { findRunner, main } from "../src/cli.ts";
import { ALL_FIXTURES, GOLDEN_DIR, PACKAGE_DIR } from "../src/fixtures.ts";
import { goldenJson, goldenOf } from "../src/golden.ts";
import { referenceRunner } from "../src/reference.ts";
import type { VariantRunner, WfcRunOutcome, WfcRunRequest } from "../src/types.ts";

const verdicts = (r: AcceptReport) => Object.fromEntries(r.fixtures.map((f) => [f.fixture, f.pass]));
const failing = (r: AcceptReport) => r.fixtures.flatMap((f) => (["result", "journal", "calls", "resume"] as const).filter((k) => f[k] !== undefined && !f[k]!.ok).map((k) => `${f.fixture}.${k}`));

/** The reference with its request or outcome bent, to show which check catches which defect. */
const bent = (name: string, req: (r: WfcRunRequest) => WfcRunRequest, out: (o: WfcRunOutcome) => WfcRunOutcome = (o) => o): VariantRunner => ({
  name,
  run: async (r) => out(await referenceRunner.run(req(r))),
});
const rewriteLines = (r: WfcRunRequest, f: (l: Record<string, unknown>) => object): WfcRunRequest => ({
  ...r,
  journal: { append: (l) => r.journal.append(f(l as Record<string, unknown>)) },
});

describe("goldens", () => {
  it("are what the reference writes today, byte for byte (core and extended)", async () => {
    for (const spec of ALL_FIXTURES) {
      const capture = await captureFixture(referenceRunner, spec);
      expect(goldenJson(goldenOf(spec, capture, referenceRunner.name)), spec.id).toBe(readFileSync(join(GOLDEN_DIR, `${spec.id}.golden.json`), "utf8"));
      expect(journalText(capture.journal), spec.id).toBe(readFileSync(join(GOLDEN_DIR, `${spec.id}.journal.jsonl`), "utf8"));
    }
  });

  it("cover the five shapes the plan names", () => {
    const g = (id: string) => JSON.parse(readFileSync(join(GOLDEN_DIR, `${id}.golden.json`), "utf8")) as { runs: { calls: { label: string; outcome: string }[]; result: Record<string, unknown> }[] };
    expect(g("a-fanout").runs[0]!.calls).toHaveLength(4);
    expect(g("b-pipeline").runs[0]!.calls).toHaveLength(9);
    expect(g("c-dedup").runs[0]!.result.unique).toEqual(["leak", "null-deref", "off-by-one", "race"]);
    const d = g("d-resume").runs;
    expect(d.map((r) => r.calls.map((c) => `${c.label}:${c.outcome}`))).toEqual([
      ["plan:answer", "work-w1:answer", "work-w2:answer", "work-w3:error", "merge:answer"],
      ["work-w3:answer", "merge:answer"],
    ]);
    expect(d.map((r) => r.result.complete)).toEqual([false, true]);
    expect(g("e-nested").runs[0]!.calls.map((c) => c.label)).toEqual(["brief", "child-history", "child-status", "child-summary", "report"]);
  });
});

describe("wfcAccept", () => {
  it("scores the reference 5/5", async () => {
    const r = await wfcAccept(referenceRunner);
    expect(failing(r)).toEqual([]);
    expect(r).toMatchObject({ passed: 5, total: 5 });
    expect(scoreTable(r)).toContain("score 5/5");
  });

  it("ignores agentIds and extension fields: rewritten ids, no cid or lane still pass", async () => {
    const r = await wfcAccept(
      bent("ids", (req) => rewriteLines(req, (l) => {
        const { cid: _c, lane: _l, ...rest } = l;
        return typeof rest.agentId === "string" ? { ...rest, agentId: `other-${rest.agentId}` } : rest;
      })),
    );
    expect(failing(r)).toEqual([]);
  });

  it("catches a runner that does not resume: fixture d only", async () => {
    const r = await wfcAccept(bent("no-resume", ({ resumeFrom: _r, ...req }) => req));
    expect(verdicts(r)).toEqual({ "a-fanout": true, "b-pipeline": true, "c-dedup": true, "d-resume": false, "e-nested": true });
    expect(failing(r)).toEqual(["d-resume.journal", "d-resume.calls", "d-resume.resume"]);
    expect(r.fixtures[3]!.journal.detail).toMatch(/second launched/);
  });

  it("catches a runner that re-journals its cache hits on resume", async () => {
    const copying: VariantRunner = {
      name: "copy-hits",
      async run(req) {
        const out = await runWorkflow(req.script, {
          backend: { name: "f", run: (c) => req.backend.run(c) },
          args: req.args,
          concurrency: 8,
          journal: { append: (e) => req.journal.append(e) },
          ...(req.resumeFrom !== undefined && { resumeFrom: parseJournal(req.resumeFrom) }),
          copyCachedToJournal: true,
          resolveWorkflow: (ref) => req.resolveWorkflow(ref),
          newAgentId: req.newAgentId,
        });
        return { status: out.status, result: out.result };
      },
    };
    const r = await wfcAccept(copying, { fixtures: ["d-resume"] });
    expect(failing(r)).toEqual(["d-resume.journal", "d-resume.resume"]);
    expect(r.fixtures[0]!.resume!.detail).toMatch(/run 2 journals 3 call\(s\) the resume rule serves from the journal \(first plan\)/);
  });

  it("catches wrong keys in the journal, and nothing else", async () => {
    const r = await wfcAccept(
      bent("key-drift", (req) => rewriteLines(req, (l) => (typeof l.key === "string" ? { ...l, key: `v2:${createHash("sha256").update(l.key).digest("hex")}` } : l))),
      { fixtures: ["a-fanout", "e-nested"] },
    );
    expect(failing(r)).toEqual(["a-fanout.journal", "e-nested.journal"]);
  });

  it("catches a changed result, a dropped line and a changed prompt", async () => {
    const mangled = await wfcAccept(bent("mangle", (q) => q, (o) => ({ ...o, result: { ...(o.result as object), extra: 1 } })), { fixtures: ["c-dedup"] });
    expect(failing(mangled)).toEqual(["c-dedup.result"]);
    expect(mangled.fixtures[0]!.result.detail).toBe("$.extra: 1 vs golden absent");
    const dropped = await wfcAccept(bent("drop", (req) => ({ ...req, journal: { append: (l) => ((l as { type: string }).type === "result" ? undefined : req.journal.append(l)) } })), { fixtures: ["b-pipeline"] });
    expect(failing(dropped)).toEqual(["b-pipeline.journal"]);
    const reworded = await wfcAccept(bent("reword", (req) => ({ ...req, script: req.script.replace("Outline a short note", "Outline a note") })), { fixtures: ["b-pipeline"] });
    expect(failing(reworded)).toEqual(["b-pipeline.result", "b-pipeline.journal", "b-pipeline.calls"]);
  });

  it("reports a runner that throws or hangs as crashed, per fixture, without stopping", async () => {
    const thrower: VariantRunner = { name: "thrower", run: async () => { throw new Error("boom"); } };
    const r = await wfcAccept(thrower, { fixtures: ["a-fanout", "d-resume"] });
    expect(r.passed).toBe(0);
    expect(r.fixtures[0]!.result.detail).toBe("status crashed, golden completed (boom)");
    const hang: VariantRunner = { name: "hang", run: () => new Promise(() => {}) };
    const h = await wfcAccept(hang, { fixtures: ["a-fanout"], timeoutMs: 50 });
    expect(h.fixtures[0]!.result.detail).toMatch(/timed out after 50 ms/);
    expect(scoreTable(h)).toMatch(/score 0\/1\nfailures:\n {2}a-fanout result: status crashed/);
  });
});

describe("the wfc-accept CLI", () => {
  const repo = resolve(PACKAGE_DIR, "../../..");
  vi.spyOn(console, "log").mockImplementation(() => {});

  it("finds the reference for packages/workflow and exits 0 on 5/5", async () => {
    expect(await findRunner(join(repo, "packages/workflow"), undefined)).toBe(referenceRunner);
    expect(await main([join(repo, "packages/workflow"), "--fixture", "a-fanout", "--json"])).toBe(0);
  });

  it("finds a variant's runner through package.json wfc.runner or src/wfc-runner.ts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wfc-accept-"));
    const body = 'export const runner = { name: "tmp-variant", run: async () => ({ status: "completed", result: null }) };\n';
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "wfc-runner.ts"), body);
    expect((await findRunner(dir, undefined)).name).toBe("tmp-variant");
    writeFileSync(join(dir, "other.mjs"), body.replace("tmp-variant", "by-manifest"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", wfc: { runner: "./other.mjs" } }));
    expect((await findRunner(dir, undefined)).name).toBe("by-manifest");
    expect(await main([dir, "--fixture", "a-fanout"])).toBe(1);
    await expect(findRunner(join(dir, "src"), undefined)).rejects.toThrow(/no runner in/);
    await expect(main([])).rejects.toThrow(/a directory/);
  });
});
