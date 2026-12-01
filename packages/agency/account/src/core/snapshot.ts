// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/snapshot.ts.
// Changed: the imports of `@cordis-accounts/contracts` point at the contracts files beside `core/` (the rest is as written).
// Capture: build an accounts-tree/0 snapshot upload from a directory holding `profiles/<name>/`.
import fs from 'node:fs';
import path from 'node:path';
import { DSH_REPO, FOLLOWING_FILES, TREE_FORMAT } from '../contracts-snapshot.ts';
import type { ProfileSnapshotUpload, TreeManifest } from '../contracts-snapshot.ts';
import type { Issue } from './issues.ts';
import { safePath } from './issues.ts';
import { looksSecret } from './lint.ts';
import { checkTree } from './validate.ts';
import type { Tree } from './tree.ts';
import { filesToBase64, MAX_FILE_BYTES, sha256Hex } from './tree.ts';

export interface CreateSnapshotOptions {
  accountId: string;
  createdByDeviceId: string;
  parentId?: string | null;
  dsh: { commit: string; version: string };
  /** Only these profiles (default: every directory under `profiles/`). */
  profiles?: string[];
  now?: () => Date;
}

export type CreateSnapshotResult =
  | { ok: true; upload: ProfileSnapshotUpload; tree: Tree }
  | { ok: false; issues: Issue[] };

/** Builds a manifest (sorted inventory, SHA-256 over bytes) for an in-memory file map. */
export function buildManifest(
  files: Map<string, Uint8Array>,
  opts: { accountId: string; dsh: { commit: string; version: string }; now?: () => Date },
): TreeManifest {
  const paths = [...files.keys()].sort();
  const profiles = new Map<string, string[]>();
  for (const p of paths) {
    const name = p.split('/')[1];
    profiles.set(name, [...(profiles.get(name) ?? []), p]);
  }
  return {
    format: TREE_FORMAT,
    accountId: opts.accountId,
    dsh: { repo: DSH_REPO, commit: opts.dsh.commit, version: opts.dsh.version },
    profiles: [...profiles.keys()].sort().map((name) => ({ name, files: profiles.get(name)! })),
    inventory: paths.map((p) => ({ path: p, sha256: sha256Hex(files.get(p)!), bytes: files.get(p)!.byteLength })),
    auth: { signature: null, keyList: null, migration: null },
    createdAt: (opts.now?.() ?? new Date()).toISOString(),
  };
}

/**
 * Captures the following files of each profile under `treeDir/profiles/<name>/` (package.json,
 * pnpm-lock.yaml, cordis.patch.yml, compatibility.json). Everything else stays local. Symlinked
 * following files are refused. The result is validated and leak-linted before it is returned.
 */
export async function createSnapshot(treeDir: string, opts: CreateSnapshotOptions): Promise<CreateSnapshotResult> {
  const profilesDir = path.join(treeDir, 'profiles');
  const files = new Map<string, Uint8Array>();
  const issues: Issue[] = [];
  let names: string[];
  try {
    names = (await fs.promises.readdir(profilesDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return { ok: false, issues: [{ rule: 'manifest.missing', path: 'profiles' }] };
  }
  if (opts.profiles) names = names.filter((n) => opts.profiles!.includes(n));
  for (const name of names) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) continue;
    for (const f of FOLLOWING_FILES) {
      const rel = `profiles/${name}/${f}`;
      const abs = path.join(profilesDir, name, f);
      let st: fs.Stats;
      try {
        st = await fs.promises.lstat(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        issues.push({ rule: 'path.symlink', path: safePath(rel, 'entry', looksSecret) });
        continue;
      }
      if (!st.isFile()) continue;
      if (st.size > MAX_FILE_BYTES) {
        issues.push({ rule: 'tree.too-large', path: rel });
        continue;
      }
      files.set(rel, new Uint8Array(await fs.promises.readFile(abs)));
    }
  }
  if (issues.length) return { ok: false, issues };
  const manifest = buildManifest(files, opts);
  const tree: Tree = { manifest, files };
  const checked = checkTree(tree, { expectedAccountId: opts.accountId });
  if (!checked.ok) return { ok: false, issues: checked.issues };
  return {
    ok: true,
    tree,
    upload: {
      parentId: opts.parentId ?? null,
      manifest,
      files: filesToBase64(files),
      createdByDeviceId: opts.createdByDeviceId,
    },
  };
}
