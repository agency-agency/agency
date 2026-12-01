// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/validate.ts.
// Changed: the imports of `@cordis-accounts/contracts` point at the contracts files beside `core/` (the rest is as written).
// accounts-tree/0 validation. Pure: takes a Tree in memory, returns `{rule, path}` issues.
import { FOLLOWING_FILES, TREE_FORMAT, TreeManifest } from '../contracts-snapshot.ts';
import type { Issue } from './issues.ts';
import { safePath } from './issues.ts';
import { lintTree, looksSecret } from './lint.ts';
import { DEP_SECTIONS, localProtocol, readLockImporter } from './lock.ts';
import type { Tree } from './tree.ts';
import { sha256Hex } from './tree.ts';

export interface ValidateOptions {
  /** When given, a manifest whose `accountId` differs is refused (`account.foreign`). */
  expectedAccountId?: string;
}

export type ValidateResult = { ok: true; manifest: TreeManifest } | { ok: false; issues: Issue[] };

const FOLLOWING = new Set<string>(FOLLOWING_FILES);
const PROFILE_PATH = /^profiles\/([a-z0-9][a-z0-9-]*)\/([^/]+)$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pathShapeRule(p: string): string | null {
  if (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\')) return 'path.absolute';
  if (p.split(/[\\/]/).includes('..')) return 'path.dotdot';
  if (p.includes('\\') || p.includes('\0') || p.split('/').some((s) => s === '' || s === '.')) return 'path.invalid';
  return null;
}

/**
 * Validates a tree against accounts-tree/0: format, schema, closed and sorted inventory with
 * SHA-256 over stored bytes, path shape, case collisions, following-files only, profile lists,
 * no `link:`/`file:` dependencies and a lockfile that matches package.json. No mutation, no I/O.
 */
export function validateTree(tree: Tree, opts: ValidateOptions = {}): ValidateResult {
  const issues: Issue[] = [];
  const m = tree.manifest;
  if (m === undefined || m === null) return { ok: false, issues: [{ rule: 'manifest.missing', path: 'manifest.json' }] };
  if (!isObject(m)) return { ok: false, issues: [{ rule: 'manifest.invalid', path: 'manifest.json' }] };

  // Format first: a future format is refused as such, not as a schema mismatch.
  if (m.format !== TREE_FORMAT) {
    return { ok: false, issues: [{ rule: typeof m.format === 'string' ? 'format.future' : 'manifest.invalid', path: 'manifest.json' }] };
  }

  // Path shape before the schema so each bad path gets its own rule.
  const inv = Array.isArray(m.inventory) ? m.inventory : [];
  inv.forEach((e, i) => {
    const p = isObject(e) ? e.path : undefined;
    if (typeof p !== 'string') return;
    const rule = pathShapeRule(p);
    if (rule) issues.push({ rule, path: `inventory[${i}]` });
  });
  [...tree.files.keys()].sort().forEach((p, i) => {
    const rule = pathShapeRule(p);
    if (rule && !issues.some((x) => x.rule === rule)) issues.push({ rule, path: `files[${i}]` });
  });
  if (issues.length) return { ok: false, issues };

  const parsed = TreeManifest.safeParse(m);
  if (!parsed.success) return { ok: false, issues: [{ rule: 'manifest.invalid', path: 'manifest.json' }] };
  const manifest = parsed.data;

  if (opts.expectedAccountId !== undefined && manifest.accountId !== opts.expectedAccountId) {
    return { ok: false, issues: [{ rule: 'account.foreign', path: 'manifest.json' }] };
  }

  const ref = (p: string, i: number) => safePath(p, `inventory[${i}]`, looksSecret);

  // Sorted, unique, case-collision free.
  const seen = new Set<string>();
  const folded = new Map<string, string>();
  manifest.inventory.forEach((e, i) => {
    if (i > 0 && !(manifest.inventory[i - 1].path < e.path) && manifest.inventory[i - 1].path !== e.path) {
      issues.push({ rule: 'inventory.unsorted', path: ref(e.path, i) });
    }
    if (seen.has(e.path)) issues.push({ rule: 'inventory.duplicate', path: ref(e.path, i) });
    seen.add(e.path);
    const f = e.path.toLowerCase();
    const prior = folded.get(f);
    if (prior !== undefined && prior !== e.path) issues.push({ rule: 'path.case-collision', path: ref(e.path, i) });
    folded.set(f, e.path);
  });
  // Case collisions among stored files that the inventory might not list.
  const foldedFiles = new Map<string, string>();
  [...tree.files.keys()].sort().forEach((p, i) => {
    const f = p.toLowerCase();
    if (foldedFiles.has(f) && !issues.some((x) => x.rule === 'path.case-collision')) {
      issues.push({ rule: 'path.case-collision', path: safePath(p, `files[${i}]`, looksSecret) });
    }
    foldedFiles.set(f, p);
  });
  if (issues.length) return { ok: false, issues };

  // Following files only.
  manifest.inventory.forEach((e, i) => {
    const mm = PROFILE_PATH.exec(e.path);
    if (!mm || !FOLLOWING.has(mm[2])) issues.push({ rule: 'path.not-following', path: ref(e.path, i) });
  });

  // Closed inventory, hashes over stored bytes.
  manifest.inventory.forEach((e, i) => {
    const bytes = tree.files.get(e.path);
    if (!bytes) return void issues.push({ rule: 'inventory.missing-file', path: ref(e.path, i) });
    if (bytes.byteLength !== e.bytes) issues.push({ rule: 'inventory.bytes-mismatch', path: ref(e.path, i) });
    if (sha256Hex(bytes) !== e.sha256) issues.push({ rule: 'inventory.sha256-mismatch', path: ref(e.path, i) });
  });
  [...tree.files.keys()].sort().forEach((p, i) => {
    if (!seen.has(p)) issues.push({ rule: 'inventory.unlisted-file', path: safePath(p, `files[${i}]`, looksSecret) });
  });

  // Profiles: every inventory path belongs to a declared profile and each profile lists exactly its paths.
  const declared = new Map<string, string[]>();
  manifest.profiles.forEach((pr, i) => {
    if (declared.has(pr.name)) issues.push({ rule: 'manifest.invalid', path: `profiles[${i}]` });
    declared.set(pr.name, pr.files);
  });
  const byProfile = new Map<string, string[]>();
  manifest.inventory.forEach((e, i) => {
    const mm = PROFILE_PATH.exec(e.path);
    if (!mm) return;
    if (!declared.has(mm[1])) issues.push({ rule: 'profile.undeclared', path: ref(e.path, i) });
    byProfile.set(mm[1], [...(byProfile.get(mm[1]) ?? []), e.path]);
  });
  manifest.profiles.forEach((pr, i) => {
    const listed = [...pr.files].sort();
    const actual = [...(byProfile.get(pr.name) ?? [])].sort();
    if (listed.length !== actual.length || listed.some((p, k) => p !== actual[k])) {
      issues.push({ rule: 'profile.files-mismatch', path: `profiles[${i}]` });
    }
    if (!pr.files.includes(`profiles/${pr.name}/package.json`)) {
      issues.push({ rule: 'profile.missing-package-json', path: `profiles/${pr.name}` });
    }
  });
  if (issues.length) return { ok: false, issues };

  // Dependencies: no local protocols; lockfile matches the manifest.
  for (const pr of manifest.profiles) {
    const pkgPath = `profiles/${pr.name}/package.json`;
    const lockPath = `profiles/${pr.name}/pnpm-lock.yaml`;
    const compatPath = `profiles/${pr.name}/compatibility.json`;
    let pkg: unknown;
    try {
      pkg = JSON.parse(Buffer.from(tree.files.get(pkgPath)!).toString('utf8'));
    } catch {
      issues.push({ rule: 'json.invalid', path: pkgPath });
      continue;
    }
    if (!isObject(pkg)) {
      issues.push({ rule: 'json.invalid', path: pkgPath });
      continue;
    }
    const compat = tree.files.get(compatPath);
    if (compat) {
      try {
        if (!isObject(JSON.parse(Buffer.from(compat).toString('utf8')))) issues.push({ rule: 'json.invalid', path: compatPath });
      } catch {
        issues.push({ rule: 'json.invalid', path: compatPath });
      }
    }
    const want: Record<string, Record<string, string>> = {};
    let depCount = 0;
    let localDep = false;
    for (const s of [...DEP_SECTIONS, 'peerDependencies']) {
      const sec = pkg[s];
      if (sec === undefined) continue;
      if (!isObject(sec) || Object.values(sec).some((v) => typeof v !== 'string')) {
        issues.push({ rule: 'json.invalid', path: pkgPath });
        continue;
      }
      for (const v of Object.values(sec) as string[]) {
        const proto = localProtocol(v);
        if (proto) {
          localDep = true;
          if (!issues.some((x) => x.rule === `deps.${proto}` && x.path === pkgPath)) issues.push({ rule: `deps.${proto}`, path: pkgPath });
        }
      }
      if (s !== 'peerDependencies') {
        want[s] = sec as Record<string, string>;
        depCount += Object.keys(sec).length;
      }
    }
    const lockBytes = tree.files.get(lockPath);
    if (!lockBytes) {
      if (depCount > 0) issues.push({ rule: 'lock.missing', path: lockPath });
      continue;
    }
    const lockText = Buffer.from(lockBytes).toString('utf8');
    const lockLocal = /:\s*['"]?(link|portal|file):/m.exec(lockText);
    if (lockLocal) {
      const rule = lockLocal[1] === 'file' ? 'deps.file' : 'deps.link';
      issues.push({ rule, path: lockPath });
      continue;
    }
    if (localDep) continue;
    const importer = readLockImporter(lockText);
    if (!importer) {
      if (depCount > 0) issues.push({ rule: 'lock.unparseable', path: lockPath });
      continue;
    }
    let mismatch = false;
    for (const s of DEP_SECTIONS) {
      const a = want[s] ?? {};
      const b = importer.sections[s];
      const names = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const n of names) if (a[n] === undefined || b[n] === undefined || b[n].specifier !== a[n]) mismatch = true;
    }
    if (mismatch) issues.push({ rule: 'lock.mismatch', path: lockPath });
  }
  if (issues.length) return { ok: false, issues };
  return { ok: true, manifest };
}

/** Validation then leak lint, as the service runs on upload and the host runs before staging. */
export function checkTree(tree: Tree, opts: ValidateOptions = {}): ValidateResult {
  const v = validateTree(tree, opts);
  if (!v.ok) return v;
  const l = lintTree(tree);
  if (!l.ok) return { ok: false, issues: l.findings };
  return v;
}
