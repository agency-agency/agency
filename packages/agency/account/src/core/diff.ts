// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/diff.ts.
// Changed: none; the file is as written.
// Tree diff in the shape of the RestoreEvent `ready.diff`.
import type { Tree } from './tree.ts';
import { sha256Hex } from './tree.ts';
import { DEP_SECTIONS } from './lock.ts';

export interface TreeDiff {
  /** Tree-relative paths added, removed or changed, sorted. */
  changed: string[];
  /** `name@spec` of plugin dependencies across all profiles, sorted. */
  plugins: { added: string[]; removed: string[]; changed: string[] };
}

function pluginSpecs(tree: Tree | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!tree) return out;
  for (const [p, bytes] of [...tree.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!/^profiles\/[^/]+\/package\.json$/.test(p)) continue;
    let pkg: Record<string, unknown>;
    try {
      pkg = JSON.parse(Buffer.from(bytes).toString('utf8'));
    } catch {
      continue;
    }
    for (const s of DEP_SECTIONS) {
      const sec = pkg?.[s];
      if (typeof sec !== 'object' || sec === null) continue;
      for (const [name, spec] of Object.entries(sec as Record<string, unknown>)) {
        if (typeof spec === 'string' && !out.has(name)) out.set(name, spec);
      }
    }
  }
  return out;
}

/** Diff from `from` (the current tree, or null when nothing is active) to `to`. */
export function diffTrees(from: Tree | null, to: Tree): TreeDiff {
  const a = new Map<string, string>();
  for (const [p, b] of from?.files ?? []) a.set(p, sha256Hex(b));
  const b = new Map<string, string>();
  for (const [p, bytes] of to.files) b.set(p, sha256Hex(bytes));
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((p) => a.get(p) !== b.get(p)).sort();
  const pa = pluginSpecs(from);
  const pb = pluginSpecs(to);
  const added: string[] = [];
  const removed: string[] = [];
  const changedPlugins: string[] = [];
  for (const [n, s] of pb) {
    if (!pa.has(n)) added.push(`${n}@${s}`);
    else if (pa.get(n) !== s) changedPlugins.push(`${n}@${s}`);
  }
  for (const [n, s] of pa) if (!pb.has(n)) removed.push(`${n}@${s}`);
  return { changed, plugins: { added: added.sort(), removed: removed.sort(), changed: changedPlugins.sort() } };
}
