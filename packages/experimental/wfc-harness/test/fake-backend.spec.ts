import { compileValidator } from "@factory-floor/workflow";
import { describe, expect, it } from "vitest";
import { DEFAULT_FAILURE, FakeBackend, fakeValue, promptHash } from "../src/fake-backend.ts";

const SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["approve", "revise"] },
    score: { type: "integer", minimum: 1, maximum: 5 },
    tags: { type: "array", items: { type: "string", minLength: 30 }, minItems: 3 },
    ok: { type: "boolean" },
    maybe: { anyOf: [{ type: "null" }, { type: "number", minimum: 10, maximum: 10 }] },
    fixed: { const: "k" },
  },
  required: ["verdict", "score", "tags", "ok", "maybe", "fixed"],
  additionalProperties: false,
};

describe("FakeBackend", () => {
  it("answers by label and prompt only, whatever the order, index, key or attempt", async () => {
    const a = new FakeBackend();
    const b = new FakeBackend();
    const x1 = await a.run({ prompt: "p1", opts: { label: "x" } });
    const y1 = await a.run({ prompt: "p2", opts: { label: "y" } });
    const y2 = await b.run({ prompt: "p2", opts: { label: "y" }, key: "v2:other", attempt: 2 });
    const x2 = await b.run({ prompt: "p1", opts: { label: "x", phase: "Q" } });
    expect(x2.text).toBe(x1.text);
    expect(y2.text).toBe(y1.text);
    expect(x1.text).not.toBe((await a.run({ prompt: "p1 changed", opts: { label: "x" } })).text);
    expect(x1.text).not.toBe((await a.run({ prompt: "p1", opts: { label: "x2" } })).text);
    expect(x1.usage).toBeUndefined();
  });

  it("answers a schema call with a value the interpreter's validator accepts", async () => {
    const be = new FakeBackend();
    for (const p of ["a", "b", "c", "d"]) {
      const out = await be.run({ prompt: p, opts: { label: "s", schema: SCHEMA } });
      expect(compileValidator(SCHEMA)(out.object)).toEqual({ ok: true });
    }
    expect(fakeValue(SCHEMA, "seed", "[[t]]")).toEqual(fakeValue(SCHEMA, "seed", "[[t]]"));
  });

  it("serves canned answers by label, as an object or as text", async () => {
    const be = new FakeBackend({ responses: { obj: { defects: ["x"] }, txt: "hello", num: { n: 1 } } });
    expect((await be.run({ prompt: "p", opts: { label: "obj", schema: { type: "object" } } })).object).toEqual({ defects: ["x"] });
    expect((await be.run({ prompt: "p", opts: { label: "txt" } })).text).toBe("hello");
    expect((await be.run({ prompt: "p", opts: { label: "num" } })).text).toBe('{"n":1}');
  });

  it("injects failures by label, consumed in call order, and records every call with its run", async () => {
    const be = new FakeBackend({ failures: { w: { times: 2 }, v: { times: 1, error: "boom" } } });
    const outs = [
      await be.run({ prompt: "1", opts: { label: "w" } }),
      await be.run({ prompt: "2", opts: { label: "v" } }),
    ];
    be.startRun(2);
    outs.push(await be.run({ prompt: "1", opts: { label: "w" } }), await be.run({ prompt: "1", opts: { label: "w" } }), await be.run({ prompt: "2", opts: { label: "v" } }));
    expect(outs.map((o) => o.error)).toEqual([DEFAULT_FAILURE, "boom", DEFAULT_FAILURE, undefined, undefined]);
    expect(be.calls.map((c) => [c.seq, c.run, c.label, c.outcome])).toEqual([
      [1, 1, "w", "error"],
      [2, 1, "v", "error"],
      [3, 2, "w", "error"],
      [4, 2, "w", "answer"],
      [5, 2, "v", "answer"],
    ]);
    expect(be.callsOf(2)).toHaveLength(3);
    expect(be.calls[0]!.promptHash).toBe(promptHash("1"));
  });

  it("waits a fixed number of event-loop turns per label, so completion order is fixed", async () => {
    const be = new FakeBackend({ turns: { slow: 6, fast: 1 } });
    const done: string[] = [];
    await Promise.all(["slow", "fast", "mid"].map((label) => be.run({ prompt: label, opts: { label } }).then(() => done.push(label))));
    expect(be.turnsFor("mid", "mid")).toBeOneOf([1, 3, 5]);
    expect(done[0]).toBe("fast");
    expect(done.at(-1)).toBe("slow");
    expect((await new FakeBackend({ usage: true }).run({ prompt: "abcd", opts: {} })).usage).toEqual({ inputTokens: 1, outputTokens: 10 });
  });
});
