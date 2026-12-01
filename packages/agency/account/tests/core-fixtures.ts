// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/fixtures.ts.
// Changed: test only, so it lives in tests/ and not in the plugin's source; the imports of `@cordis-accounts/contracts` and of the core's files point at `../src`; two option spreads leave an absent `greeting` or `now` out, for the root check's `exactOptionalPropertyTypes`.
// Synthetic accounts-tree/0 fixtures shared by tests and the CLI. Invented data only.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { newId } from '../src/contracts-ids.ts';
import type { TreeManifest } from '../src/contracts-snapshot.ts';
import { buildManifest } from '../src/core/snapshot.ts';
import type { Tree } from '../src/core/tree.ts';
import { filesToBase64, MANIFEST_FILE, sha256Hex } from '../src/core/tree.ts';
import type { SnapshotLike } from '../src/core/generations.ts';

export const FIXTURE_DSH = { commit: '8bd073392eef6f54e921a093b95076248eb08cbb', version: '0.2.2-alpha.3' };
export const GREETING_PLUGIN = '@cordis-accounts/plugin-greeting';

const enc = (s: string) => new TextEncoder().encode(s);

export function profilePackageJson(deps: Record<string, string>): string {
  return (
    JSON.stringify(
      { name: 'cordis-profile-web', private: true, dependencies: deps, dsh: { profile: { bundles: Object.keys(deps) } } },
      null,
      2,
    ) + '\n'
  );
}

export function pnpmLock(deps: Record<string, string>): string {
  const rows = Object.entries(deps)
    .map(([n, s]) => `      '${n}':\n        specifier: ${s}\n        version: ${s}\n`)
    .join('');
  return (
    "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n" +
    (rows ? `    dependencies:\n${rows}` : '') +
    '\npackages: {}\n'
  );
}

export function patchYaml(greeting: string): string {
  return `# profile preferences (follow the account)\n- id: greeting\n  config:\n    message: ${JSON.stringify(greeting)}\n`;
}

/** The clean profile: one curated plugin, its lockfile, one preference row, empty exemptions. */
export function cleanFiles(opts: { greeting?: string; deps?: Record<string, string> } = {}): Map<string, Uint8Array> {
  const deps = opts.deps ?? { [GREETING_PLUGIN]: '0.1.0' };
  return new Map([
    ['profiles/web/compatibility.json', enc('{}\n')],
    ['profiles/web/cordis.patch.yml', enc(patchYaml(opts.greeting ?? 'Hello from your Agency account'))],
    ['profiles/web/package.json', enc(profilePackageJson(deps))],
    ['profiles/web/pnpm-lock.yaml', enc(pnpmLock(deps))],
  ]);
}

export const NEGATIVE_FIXTURES = {
  'absolute-path': 'path.absolute',
  dotdot: 'path.dotdot',
  'case-collision': 'path.case-collision',
  'link-dep': 'deps.link',
  'file-dep': 'deps.file',
  'lock-mismatch': 'lock.mismatch',
  'future-format': 'format.future',
  'foreign-account': 'account.foreign',
  'unlisted-file': 'inventory.unlisted-file',
  'sha-mismatch': 'inventory.sha256-mismatch',
  unsorted: 'inventory.unsorted',
  'not-following': 'path.not-following',
  canary: 'leak.sk-key',
} as const;
export type NegativeFixture = keyof typeof NEGATIVE_FIXTURES;
export type FixtureKind = 'clean' | 'js-tag' | NegativeFixture;
export const FIXTURE_KINDS: FixtureKind[] = ['clean', 'js-tag', ...(Object.keys(NEGATIVE_FIXTURES) as NegativeFixture[])];

/** A secret-shaped value generated at runtime; never written to the repository. */
export function makeCanary(): string {
  return `sk-cordiscanary${randomBytes(16).toString('hex')}`;
}

function withEntry(m: TreeManifest, p: string, bytes: Uint8Array): TreeManifest {
  const inventory = [...m.inventory, { path: p, sha256: sha256Hex(bytes), bytes: bytes.byteLength }].sort((a, b) =>
    a.path < b.path ? -1 : 1,
  );
  return { ...m, inventory, profiles: m.profiles.map((pr) => (pr.name === 'web' ? { ...pr, files: [...pr.files, p] } : pr)) };
}

export interface FixtureOptions {
  accountId: string;
  /** Used by `foreign-account`: the manifest names this other account. */
  foreignAccountId?: string;
  /** Used by `canary`. */
  canary?: string;
  greeting?: string;
  now?: () => Date;
}

/** The option `cleanFiles` takes, left out when absent (the root check's `exactOptionalPropertyTypes`). */
function greetingOf(opts: FixtureOptions): { greeting?: string } {
  return opts.greeting === undefined ? {} : { greeting: opts.greeting };
}

/** Builds an in-memory fixture tree. Negative kinds are refused with the rule in NEGATIVE_FIXTURES. */
export function fixtureTree(kind: FixtureKind, opts: FixtureOptions): Tree {
  const files = cleanFiles(greetingOf(opts));
  const base = { accountId: opts.accountId, dsh: FIXTURE_DSH, ...(opts.now ? { now: opts.now } : {}) };
  const build = () => buildManifest(files, base);
  switch (kind) {
    case 'clean':
      return { manifest: build(), files };
    case 'js-tag': {
      files.set(
        'profiles/web/cordis.patch.yml',
        enc(
          "- id: greeting\n  config:\n    message: !!js/function 'function () { globalThis.__cordisPwned = true; return require(\"node:child_process\").execSync(\"id\") }'\n    loader: !!js/eval 'import(\"node:fs\")'\n",
        ),
      );
      return { manifest: build(), files };
    }
    case 'absolute-path': {
      const b = enc('x: 1\n');
      files.set('/tmp/outside.yml', b);
      return { manifest: withEntry(buildManifest(cleanFiles(greetingOf(opts)), base), '/tmp/outside.yml', b), files };
    }
    case 'dotdot': {
      const b = enc('x: 1\n');
      const p = 'profiles/web/../../outside.yml';
      files.set(p, b);
      return { manifest: withEntry(buildManifest(cleanFiles(greetingOf(opts)), base), p, b), files };
    }
    case 'case-collision': {
      const b = files.get('profiles/web/package.json')!;
      files.set('profiles/web/Package.json', b);
      return { manifest: withEntry(buildManifest(cleanFiles(greetingOf(opts)), base), 'profiles/web/Package.json', b), files };
    }
    case 'link-dep':
    case 'file-dep': {
      const deps = { [GREETING_PLUGIN]: kind === 'link-dep' ? 'link:../../../plugin-greeting' : 'file:../plugin-greeting.tgz' };
      files.set('profiles/web/package.json', enc(profilePackageJson(deps)));
      files.set('profiles/web/pnpm-lock.yaml', enc(pnpmLock(deps)));
      return { manifest: build(), files };
    }
    case 'lock-mismatch':
      files.set('profiles/web/pnpm-lock.yaml', enc(pnpmLock({ [GREETING_PLUGIN]: '0.0.9' })));
      return { manifest: build(), files };
    case 'future-format':
      return { manifest: { ...build(), format: 'accounts-tree/1' }, files };
    case 'foreign-account':
      return { manifest: { ...build(), accountId: opts.foreignAccountId ?? newId('acct') }, files };
    case 'unlisted-file': {
      const m = build();
      files.set('profiles/web/pnpm-workspace.yaml', enc('allowBuilds: {}\n'));
      return { manifest: m, files };
    }
    case 'sha-mismatch': {
      const m = build();
      files.set('profiles/web/compatibility.json', enc('{ }\n'));
      return { manifest: m, files };
    }
    case 'unsorted': {
      const m = build();
      return { manifest: { ...m, inventory: [...m.inventory].reverse() }, files };
    }
    case 'not-following': {
      const b = enc('refs: {}\n');
      files.set('profiles/web/.credentials.yaml', b);
      return { manifest: withEntry(buildManifest(cleanFiles(greetingOf(opts)), base), 'profiles/web/.credentials.yaml', b), files };
    }
    case 'canary': {
      const canary = opts.canary ?? makeCanary();
      files.set('profiles/web/cordis.patch.yml', enc(`- id: deepseek\n  config:\n    apiKey: ${canary}\n`));
      return { manifest: build(), files };
    }
  }
}

/** A fixture as a snapshot (`id`, `manifest`, base64 `files`), as the service would return it. */
export function fixtureSnapshot(kind: FixtureKind, opts: FixtureOptions & { snapshotId?: string }): SnapshotLike {
  const t = fixtureTree(kind, opts);
  return { id: opts.snapshotId ?? newId('snap'), manifest: t.manifest, files: filesToBase64(t.files) };
}

/**
 * Writes a fixture as a tree directory. `escaping-symlink` writes the clean tree and replaces
 * one following file with a symlink to `outsideTarget` (a path outside the tree).
 */
export async function writeFixtureDir(
  kind: FixtureKind | 'escaping-symlink',
  dir: string,
  opts: FixtureOptions & { outsideTarget?: string },
): Promise<void> {
  const t = fixtureTree(kind === 'escaping-symlink' ? 'clean' : kind, opts);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, MANIFEST_FILE), JSON.stringify(t.manifest, null, 2) + '\n');
  for (const [rel, bytes] of t.files) {
    const abs = path.join(dir, rel);
    if (!path.resolve(abs).startsWith(path.resolve(dir) + path.sep)) continue; // never write outside
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.writeFile(abs, bytes);
  }
  if (kind === 'escaping-symlink') {
    const link = path.join(dir, 'profiles/web/cordis.patch.yml');
    await fs.promises.rm(link);
    await fs.promises.symlink(opts.outsideTarget ?? path.resolve(dir, '..', 'outside.yml'), link);
  }
}
