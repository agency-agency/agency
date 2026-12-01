// Donor: cordis-accounts@8072e55 (origin/main) packages/core/test/snapshot.test.ts.
// Changed: the guard, the helpers and the imports are the files beside this one (`core-guard.ts`, `core-helpers.ts`, `core-index.ts`, `../src/contracts-*.ts`); the rest is as written.
import './core-guard.ts';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { newId } from '../src/contracts-ids.ts';
import { ProfileSnapshotUpload } from '../src/contracts-snapshot.ts';
import { applyGeneration, cleanFiles, createSnapshot, FIXTURE_DSH, stage, treeFromSnapshot, validateTree } from './core-index.ts';
import { tmp } from './core-helpers.ts';

const acct = newId('acct');
const dev = newId('dev');

async function writeProfileHome(root: string) {
  for (const [p, b] of cleanFiles({ greeting: 'captured' })) {
    await fs.promises.mkdir(path.dirname(path.join(root, p)), { recursive: true });
    await fs.promises.writeFile(path.join(root, p), b);
  }
  // Things that stay local.
  await fs.promises.writeFile(path.join(root, '.credentials.yaml'), 'refs: {}\n');
  await fs.promises.writeFile(path.join(root, '.env'), 'X=1\n');
  await fs.promises.writeFile(path.join(root, 'cordis.patch.yml'), '- id: machine\n');
  await fs.promises.mkdir(path.join(root, 'profiles/web/node_modules/x'), { recursive: true });
  await fs.promises.writeFile(path.join(root, 'profiles/web/node_modules/x/index.js'), '');
  await fs.promises.mkdir(path.join(root, 'profiles/web/sessions'), { recursive: true });
  await fs.promises.writeFile(path.join(root, 'profiles/web/sessions/chat.jsonl'), '{}\n');
}

describe('createSnapshot', () => {
  it('captures only the following files, with a sorted inventory over stored bytes', async () => {
    const root = await tmp('capture');
    await writeProfileHome(root);
    const r = await createSnapshot(root, { accountId: acct, createdByDeviceId: dev, dsh: FIXTURE_DSH });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(ProfileSnapshotUpload.safeParse(r.upload).success).toBe(true);
    expect(Object.keys(r.upload.files)).toEqual([
      'profiles/web/compatibility.json',
      'profiles/web/cordis.patch.yml',
      'profiles/web/package.json',
      'profiles/web/pnpm-lock.yaml',
    ]);
    expect(r.upload.manifest.inventory.map((e) => e.path)).toEqual(Object.keys(r.upload.files));
    expect(r.upload.parentId).toBeNull();
    const back = treeFromSnapshot(r.upload);
    expect(back.ok && validateTree(back.tree, { expectedAccountId: acct }).ok).toBe(true);
  });

  it('round-trips capture → stage → apply on another home', async () => {
    const root = await tmp('capture2');
    await writeProfileHome(path.join(root, 'a'));
    const r = await createSnapshot(path.join(root, 'a'), { accountId: acct, createdByDeviceId: dev, dsh: FIXTURE_DSH });
    if (!r.ok) throw new Error('capture');
    const home = path.join(root, 'b-home');
    await fs.promises.mkdir(home);
    const s = await stage({ id: newId('snap'), ...r.upload }, path.join(root, 'b-stage'), { home, expectedAccountId: acct });
    if (!s.ok) throw new Error('stage');
    const a = await applyGeneration(home, s.stageDir);
    expect(a.ok).toBe(true);
    expect(await fs.promises.readFile(path.join(home, 'active/tree/profiles/web/cordis.patch.yml'), 'utf8')).toContain('captured');
  });

  it('refuses a symlinked following file', async () => {
    const root = await tmp('capture3');
    await writeProfileHome(root);
    await fs.promises.rm(path.join(root, 'profiles/web/compatibility.json'));
    await fs.promises.symlink(path.join(root, '.credentials.yaml'), path.join(root, 'profiles/web/compatibility.json'));
    const r = await createSnapshot(root, { accountId: acct, createdByDeviceId: dev, dsh: FIXTURE_DSH });
    expect(r).toEqual({ ok: false, issues: [{ rule: 'path.symlink', path: 'profiles/web/compatibility.json' }] });
  });
});
