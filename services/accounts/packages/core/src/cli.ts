#!/usr/bin/env node
// accounts-core: validate | lint | diff | stage | apply | apply-fixture | restore-fixture | recover | state
// Output is JSON lines (events, then one result object). It reports rules and relative paths only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newId } from '@cordis-accounts/contracts';
import { diffTrees } from './diff.ts';
import { FIXTURE_KINDS, fixtureSnapshot } from './fixtures.ts';
import type { FixtureKind } from './fixtures.ts';
import { applyGeneration, INJECTION_POINTS, readGenerationState, recover, restorePrevious, stage } from './generations.ts';
import type { InjectionPoint, SnapshotLike } from './generations.ts';
import { lintTree } from './lint.ts';
import type { Tree, TreeResult } from './tree.ts';
import { readTreeDir, treeFromSnapshot } from './tree.ts';
import { validateTree } from './validate.ts';

export interface CliIO {
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE = `usage: accounts-core <command> [args]
  validate <tree-dir|snapshot.json> [--account <acct_…>]
  lint <tree-dir|snapshot.json>
  diff <from-tree|-> <to-tree>
  stage <snapshot.json> --stage-root <dir> [--home <dir>] [--account <acct_…>]
  apply --home <dir> --stage-dir <dir> [--inject <point>]
  apply-fixture --home <dir> --stage-root <dir> [--fixture <kind>] [--account <acct_…>] [--greeting <text>] [--inject <point>]
  restore-fixture --home <dir>
  recover --home <dir>
  state --home <dir>
fixtures: ${FIXTURE_KINDS.join(', ')}
inject points: ${INJECTION_POINTS.join(', ')}`;

function parseArgs(argv: string[]): { pos: string[]; flags: Record<string, string> } {
  const pos: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`missing value for ${a}`);
      flags[a.slice(2)] = v;
      i++;
    } else pos.push(a);
  }
  return { pos, flags };
}

class UsageError extends Error {}

async function loadInput(p: string): Promise<TreeResult & { snapshot?: SnapshotLike }> {
  const st = await fs.promises.stat(p);
  if (st.isDirectory()) return readTreeDir(p);
  let doc: unknown;
  try {
    doc = JSON.parse(await fs.promises.readFile(p, 'utf8'));
  } catch {
    return { ok: false, issues: [{ rule: 'json.invalid', path: path.basename(p) }] };
  }
  const s = doc as SnapshotLike;
  const r = treeFromSnapshot(s ?? { manifest: undefined, files: undefined });
  return r.ok ? { ...r, snapshot: s } : r;
}

function need(flags: Record<string, string>, k: string): string {
  const v = flags[k];
  if (!v) throw new UsageError(`--${k} is required`);
  return v;
}

function injectPoint(flags: Record<string, string>): InjectionPoint | undefined {
  const v = flags.inject;
  if (v === undefined) return undefined;
  if (!(INJECTION_POINTS as readonly string[]).includes(v)) throw new UsageError('unknown --inject point');
  return v as InjectionPoint;
}

export async function main(argv: string[], io: CliIO): Promise<number> {
  const json = (o: unknown) => io.out(JSON.stringify(o));
  const [cmd, ...rest] = argv;
  try {
    const { pos, flags } = parseArgs(rest);
    switch (cmd) {
      case 'validate': {
        if (!pos[0]) throw new UsageError('validate needs a path');
        const r = await loadInput(pos[0]);
        if (!r.ok) return json({ ok: false, issues: r.issues }), 1;
        const v = validateTree(r.tree, { expectedAccountId: flags.account });
        json(v.ok ? { ok: true, accountId: v.manifest.accountId, files: v.manifest.inventory.length } : { ok: false, issues: v.issues });
        return v.ok ? 0 : 1;
      }
      case 'lint': {
        if (!pos[0]) throw new UsageError('lint needs a path');
        const r = await loadInput(pos[0]);
        if (!r.ok) return json({ ok: false, issues: r.issues }), 1;
        const l = lintTree(r.tree);
        json(l);
        return l.ok ? 0 : 1;
      }
      case 'diff': {
        if (!pos[0] || !pos[1]) throw new UsageError('diff needs two paths');
        let from: Tree | null = null;
        if (pos[0] !== '-') {
          const a = await loadInput(pos[0]);
          if (!a.ok) return json({ ok: false, issues: a.issues }), 1;
          from = a.tree;
        }
        const b = await loadInput(pos[1]);
        if (!b.ok) return json({ ok: false, issues: b.issues }), 1;
        json({ ok: true, diff: diffTrees(from, b.tree) });
        return 0;
      }
      case 'stage': {
        if (!pos[0]) throw new UsageError('stage needs a snapshot.json');
        const snap = JSON.parse(await fs.promises.readFile(pos[0], 'utf8')) as SnapshotLike;
        const r = await stage(snap, need(flags, 'stage-root'), { home: flags.home, expectedAccountId: flags.account, onEvent: json });
        json(r.ok ? { ok: true, generationId: r.generationId, stageDir: r.stageDir } : { ok: false, issues: r.issues });
        return r.ok ? 0 : 1;
      }
      case 'apply': {
        const r = await applyGeneration(need(flags, 'home'), need(flags, 'stage-dir'), { injectFailure: injectPoint(flags), onEvent: json });
        json({ receipt: r.receipt });
        return r.ok ? 0 : 1;
      }
      case 'apply-fixture': {
        const home = need(flags, 'home');
        const kind = (flags.fixture ?? 'clean') as FixtureKind;
        if (!FIXTURE_KINDS.includes(kind)) throw new UsageError('unknown --fixture');
        const accountId = flags.account ?? newId('acct');
        const snap = fixtureSnapshot(kind, { accountId, greeting: flags.greeting });
        const s = await stage(snap, need(flags, 'stage-root'), { home, expectedAccountId: accountId, onEvent: json });
        if (!s.ok) return json({ ok: false, issues: s.issues }), 1;
        const r = await applyGeneration(home, s.stageDir, { injectFailure: injectPoint(flags), onEvent: json });
        json({ receipt: r.receipt });
        return r.ok ? 0 : 1;
      }
      case 'restore-fixture': {
        const r = await restorePrevious(need(flags, 'home'), { onEvent: json });
        json({ ok: r.ok, activeGenerationId: r.activeGenerationId, previousGenerationId: r.previousGenerationId });
        return r.ok ? 0 : 1;
      }
      case 'recover': {
        const r = await recover(need(flags, 'home'), { onEvent: json });
        json({ ok: true, action: r.action, found: r.found, activeGenerationId: r.activeGenerationId, previousGenerationId: r.previousGenerationId });
        return 0;
      }
      case 'state': {
        json(await readGenerationState(need(flags, 'home')));
        return 0;
      }
      case undefined:
        io.err(USAGE);
        return 2;
      case 'help':
      case '--help':
        io.out(USAGE);
        return 0;
      default:
        throw new UsageError('unknown command');
    }
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`accounts-core: ${e.message}`);
      io.err(USAGE);
      return 2;
    }
    // Never echo error messages that might quote file contents; name the class only.
    io.err(`accounts-core: internal error (${(e as Error)?.name ?? 'Error'}${(e as NodeJS.ErrnoException)?.code ? ` ${(e as NodeJS.ErrnoException).code}` : ''})`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), {
    out: (l) => process.stdout.write(l + '\n'),
    err: (l) => process.stderr.write(l + '\n'),
  }).then((code) => {
    process.exitCode = code;
  });
}
