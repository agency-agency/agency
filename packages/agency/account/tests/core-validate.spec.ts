// Donor: cordis-accounts@8072e55 (origin/main) packages/core/test/validate.test.ts.
// Changed: the guard, the helpers and the imports are the files beside this one (`core-guard.ts`, `core-helpers.ts`, `core-index.ts`, `../src/contracts-*.ts`); the rest is as written.
import './core-guard.ts';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FOLLOWING_FILES, TreeManifest } from '../src/contracts-snapshot.ts';
import { newId } from '../src/contracts-ids.ts';
import {
  checkTree,
  diffTrees,
  filesToBase64,
  fixtureTree,
  GREETING_PLUGIN,
  lintTree,
  NEGATIVE_FIXTURES,
  readLockImporter,
  readTreeDir,
  treeFromSnapshot,
  validateTree,
  writeFixtureDir,
} from './core-index.ts';
import type { NegativeFixture } from './core-index.ts';
import { tmp } from './core-helpers.ts';

const acct = newId('acct');
const other = newId('acct');
const SAFE = /^(?:[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*|(?:inventory|files|entry|profiles)\[\d+\])$/;

describe('validateTree', () => {
  it('accepts the clean tree, in memory and after a snapshot round trip', () => {
    const t = fixtureTree('clean', { accountId: acct });
    const v = validateTree(t, { expectedAccountId: acct });
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(TreeManifest.parse(v.manifest).format).toBe('accounts-tree/0');
    const paths = v.manifest.inventory.map((e) => e.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths.map((p) => p.split('/').at(-1)).sort()).toEqual([...FOLLOWING_FILES].sort());
    const round = treeFromSnapshot({ manifest: t.manifest, files: filesToBase64(t.files) });
    expect(round.ok && validateTree(round.tree).ok).toBe(true);
    expect(lintTree(t).ok).toBe(true);
  });

  it('accepts the clean tree read from a directory', async () => {
    const dir = path.join(await tmp('clean'), 'tree');
    await writeFixtureDir('clean', dir, { accountId: acct });
    const r = await readTreeDir(dir);
    expect(r.ok).toBe(true);
    if (r.ok) expect(checkTree(r.tree, { expectedAccountId: acct }).ok).toBe(true);
  });

  for (const [kind, rule] of Object.entries(NEGATIVE_FIXTURES) as Array<[NegativeFixture, string]>) {
    it(`refuses ${kind} with {rule: ${rule}, path} only`, () => {
      const t = fixtureTree(kind, { accountId: acct, foreignAccountId: other });
      const r = checkTree(t, { expectedAccountId: acct });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.issues.map((i) => i.rule)).toContain(rule);
      for (const i of r.issues) {
        expect(Object.keys(i).every((k) => k === 'rule' || k === 'path')).toBe(true);
        expect(i.rule).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
        if (i.path !== undefined) expect(i.path).toMatch(SAFE);
      }
    });
  }

  it('reports absolute and dotdot paths positionally, never echoing them', () => {
    for (const kind of ['absolute-path', 'dotdot'] as const) {
      const r = validateTree(fixtureTree(kind, { accountId: acct }));
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.issues[0]!.path).toMatch(/^(inventory|files)\[\d+\]$/);
        expect(JSON.stringify(r.issues)).not.toContain('outside');
      }
    }
  });

  it('refuses an escaping symlink in a tree directory', async () => {
    const root = await tmp('symlink');
    const outside = path.join(root, 'outside.yml');
    await fs.promises.writeFile(outside, 'x: 1\n');
    const dir = path.join(root, 'tree');
    await writeFixtureDir('escaping-symlink', dir, { accountId: acct, outsideTarget: outside });
    const r = await readTreeDir(dir);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues).toEqual([{ rule: 'path.symlink-escape', path: 'profiles/web/cordis.patch.yml' }]);
  });

  it('refuses an in-tree symlink as path.symlink', async () => {
    const dir = path.join(await tmp('symlink-in'), 'tree');
    await writeFixtureDir('clean', dir, { accountId: acct });
    await fs.promises.symlink('package.json', path.join(dir, 'profiles/web/alias.json'));
    const r = await readTreeDir(dir);
    expect(!r.ok && r.issues[0]).toEqual({ rule: 'path.symlink', path: 'profiles/web/alias.json' });
  });

  it('refuses a missing manifest, a non-object manifest and invalid base64', () => {
    expect(validateTree({ manifest: undefined, files: new Map() })).toEqual({ ok: false, issues: [{ rule: 'manifest.missing', path: 'manifest.json' }] });
    expect(validateTree({ manifest: [1], files: new Map() })).toEqual({ ok: false, issues: [{ rule: 'manifest.invalid', path: 'manifest.json' }] });
    const r = treeFromSnapshot({ manifest: {}, files: { 'profiles/web/package.json': 'not base64!' } });
    expect(r).toEqual({ ok: false, issues: [{ rule: 'files.base64', path: 'profiles/web/package.json' }] });
  });

  it('requires a lockfile when the profile has dependencies', () => {
    const t = fixtureTree('clean', { accountId: acct });
    t.files.delete('profiles/web/pnpm-lock.yaml');
    const m = t.manifest as TreeManifest;
    const r = validateTree({
      files: t.files,
      manifest: {
        ...m,
        inventory: m.inventory.filter((e) => !e.path.endsWith('pnpm-lock.yaml')),
        profiles: m.profiles.map((p) => ({ ...p, files: p.files.filter((f) => !f.endsWith('pnpm-lock.yaml')) })),
      },
    });
    expect(r).toEqual({ ok: false, issues: [{ rule: 'lock.missing', path: 'profiles/web/pnpm-lock.yaml' }] });
  });
});

describe('readLockImporter', () => {
  it('reads the root importer specifiers as text', () => {
    const t = fixtureTree('clean', { accountId: acct });
    const lock = readLockImporter(Buffer.from(t.files.get('profiles/web/pnpm-lock.yaml')!).toString('utf8'));
    expect(lock?.lockfileVersion).toBe('9.0');
    expect(lock?.sections.dependencies[GREETING_PLUGIN]).toEqual({ specifier: '0.1.0', version: '0.1.0' });
  });
});

describe('diffTrees', () => {
  it('reports the greeting plugin as added against nothing, and changes between trees', () => {
    const a = fixtureTree('clean', { accountId: acct, greeting: 'one' });
    const d0 = diffTrees(null, a);
    expect(d0.plugins).toEqual({ added: [`${GREETING_PLUGIN}@0.1.0`], removed: [], changed: [] });
    expect(d0.changed).toHaveLength(4);
    const b = fixtureTree('clean', { accountId: acct, greeting: 'two' });
    expect(diffTrees(a, b)).toEqual({ changed: ['profiles/web/cordis.patch.yml'], plugins: { added: [], removed: [], changed: [] } });
    expect(diffTrees(b, b).changed).toEqual([]);
  });
});
