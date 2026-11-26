/**
 * wfc-accept <dir> [--runner <module>] [--fixture <id>]... [--extended | --all] [--json] [--timeout <seconds>]
 * wfc-accept --write-golden
 *
 * Scores the workflow variant in <dir> against the fixtures and prints the score table: the core five by default, the
 * extended four (f to i) with --extended, all nine with --all, or the named ones. The runner is found as:
 *   1. --runner <module>: a module (path) that exports `runner` (or a default export) implementing VariantRunner;
 *   2. the `wfc.runner` field of <dir>/package.json, a path relative to <dir>;
 *   3. <dir>/src/wfc-runner.ts;
 *   4. the built-in reference runner, when <dir> is the `@factory-floor/workflow` package itself.
 * Exit 0 when every fixture passes, 1 when one fails, 2 on a usage error or when no runner is found.
 * --write-golden regenerates fixtures/golden/ (every fixture) from the reference runner.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { scoreTable, wfcAccept, type FixtureSet } from "./accept.ts";
import { PACKAGE_DIR } from "./fixtures.ts";
import { writeGoldens } from "./golden.ts";
import { referenceRunner } from "./reference.ts";
import type { VariantRunner } from "./types.ts";

const USAGE = "usage: wfc-accept <dir> [--runner <module>] [--fixture <id>]... [--extended | --all] [--json] [--timeout <seconds>]\n       wfc-accept --write-golden";

class UsageError extends Error {}

/** The repo root: three levels above this package (packages/experimental/wfc-harness). */
const REPO_ROOT = resolve(PACKAGE_DIR, "../../..");

/** A path as given, else relative to the repo root, so `wfc-accept packages/workflow` works from anywhere. */
function locate(p: string): string {
  if (isAbsolute(p)) return p;
  const here = resolve(process.cwd(), p);
  return existsSync(here) ? here : resolve(REPO_ROOT, p);
}

async function importRunner(module: string): Promise<VariantRunner> {
  const mod = (await import(pathToFileURL(module).href)) as { runner?: unknown; default?: unknown };
  const r = (mod.runner ?? mod.default) as Partial<VariantRunner> | undefined;
  if (r === undefined || typeof r.run !== "function") throw new UsageError(`${module} exports no runner (want \`export const runner\` with run())`);
  return { name: typeof r.name === "string" ? r.name : module, run: r.run.bind(r) };
}

export async function findRunner(dir: string, explicit: string | undefined): Promise<VariantRunner> {
  if (explicit !== undefined) return importRunner(locate(explicit));
  if (!existsSync(dir)) throw new UsageError(`no such directory: ${dir}`);
  const manifest = join(dir, "package.json");
  const pkg = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, "utf8")) as { name?: string; wfc?: { runner?: unknown } }) : {};
  if (typeof pkg.wfc?.runner === "string") return importRunner(resolve(dir, pkg.wfc.runner));
  const conventional = join(dir, "src", "wfc-runner.ts");
  if (existsSync(conventional)) return importRunner(conventional);
  if (pkg.name === "@factory-floor/workflow") return referenceRunner;
  throw new UsageError(`no runner in ${dir}: add "wfc": {"runner": "./src/…"} to its package.json, or src/wfc-runner.ts`);
}

export async function main(argv: readonly string[]): Promise<number> {
  const fixtures: string[] = [];
  let dir: string | undefined;
  let runner: string | undefined;
  let json = false;
  let writeGolden = false;
  let set: FixtureSet | undefined;
  let timeoutMs: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new UsageError(`${a} needs a value`);
      return v;
    };
    if (a === "--runner") runner = value();
    else if (a === "--fixture") fixtures.push(value());
    else if (a === "--json") json = true;
    else if (a === "--write-golden") writeGolden = true;
    else if (a === "--extended" || a === "--all") {
      if (set !== undefined) throw new UsageError("--extended and --all are exclusive");
      set = a === "--all" ? "all" : "extended";
    }
    else if (a === "--timeout") {
      const s = Number(value());
      if (!(s > 0)) throw new UsageError("--timeout wants a positive number of seconds");
      timeoutMs = s * 1000;
    } else if (a === "-h" || a === "--help") {
      console.log(USAGE);
      return 0;
    } else if (a.startsWith("-")) throw new UsageError(`unknown option ${a}`);
    else if (dir === undefined) dir = a;
    else throw new UsageError(`one directory only (got ${dir} and ${a})`);
  }
  if (writeGolden) {
    if (dir !== undefined || runner !== undefined) throw new UsageError("--write-golden takes no directory or runner: goldens come from the reference");
    for (const p of await writeGoldens()) console.log(`wrote ${p}`);
    return 0;
  }
  if (dir === undefined && runner === undefined) throw new UsageError("a directory (or --runner) is required");
  const r = await findRunner(locate(dir ?? "."), runner);
  if (set !== undefined && fixtures.length > 0) throw new UsageError("--fixture names fixtures; drop --extended/--all");
  const report = await wfcAccept(r, { ...(fixtures.length > 0 && { fixtures }), ...(set !== undefined && { set }), ...(timeoutMs !== undefined && { timeoutMs }) });
  console.log(json ? JSON.stringify(report, null, 2) : scoreTable(report));
  return report.passed === report.total ? 0 : 1;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      if (e instanceof UsageError) {
        console.error(`wfc-accept: ${e.message}\n${USAGE}`);
        process.exit(2);
      }
      console.error(e);
      process.exit(1);
    },
  );
}
