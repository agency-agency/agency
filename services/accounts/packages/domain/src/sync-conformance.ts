// Conformance suite for agencies, skills and keys (sync.ts). Variants call
//   runSyncConformance('d1', async () => ({ store, sync, cascades: true }))
// `cascades`: the account store and the sync tables share one database, so account deletion and the empty-account
// check cover the sync rows too.
import { SYNC_ACCOUNT_LIMITS } from '@cordis-accounts/contracts';
import { describe, expect, it } from 'vitest';
import { AccountDomain, type Principal, type ProviderIdentity } from './domain.ts';
import { DomainError, type ErrorCode } from './errors.ts';
import type { AccountStore } from './store.ts';
import {
  ACCOUNT_SKILLS_MAX_BYTES,
  KEY_CT_MAX_BYTES,
  SKILL_FILE_MAX_BYTES,
  SKILL_PUSH_MAX_BYTES,
  type SyncStore,
} from './sync.ts';
import { ADA_GOOGLE, BRAM_GITHUB, LINUX_REPORT, expectCode, principal } from './conformance.ts';

export interface SyncUnderTest {
  store: AccountStore;
  sync: SyncStore;
  cascades?: boolean;
  close?: () => Promise<void>;
}

const b64 = (bytes: number) => btoa(String.fromCharCode(...new Uint8Array(bytes).map((_, i) => (i * 7) & 255)));
export const IV = b64(12);
export const skillBody = (agency: string, skill: string, files: Record<string, string> = { 'SKILL.md': `# ${skill}\n` }, extra: Record<string, unknown> = {}) => ({
  agency,
  skill,
  kind: 'authored',
  baseline: null,
  files: Object.entries(files).map(([path, content]) => ({ path, content })),
  ...extra,
});
export const vaultBody = () => ({
  schema: 1,
  wraps: [{ kind: 'passphrase', kdf: { name: 'scrypt', N: 32768, r: 8, p: 1, salt: b64(16) }, alg: 'A256GCM', iv: IV, ct: b64(48) }],
});
export const keyBody = (name: string, ctBytes = 64) => ({ name, alg: 'A256GCM', iv: IV, ct: b64(ctBytes) });

async function refused(p: Promise<unknown>, code: ErrorCode, check?: string): Promise<DomainError> {
  const e = await expectCode(p, code);
  if (check !== undefined) expect(e.detail.check ?? e.detail.limit).toBe(check);
  return e;
}

/** Gives a new account of `identity` a row in every table of SYNC_TABLES, and answers its id. */
export async function accountWithSyncRows(domain: AccountDomain, identity: ProviderIdentity): Promise<string> {
  const { account } = await domain.signIn(identity);
  const dp = principal(account.id, 'device');
  await domain.registerDevice(dp, LINUX_REPORT);
  const sync = domain.sync!;
  await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
  await sync.putSkill(dp, 'master', 'notes', null, skillBody('master', 'notes'));
  await sync.putVault(dp, null, vaultBody());
  await sync.putKey(dp, 'K', keyBody('K'));
  await sync.assignKeys(dp, 'master', { schema: 1, agency: 'master', keys: ['K'] });
  return account.id;
}

export function runSyncConformance(name: string, make: () => Promise<SyncUnderTest>): void {
  async function setup() {
    const sut = await make();
    const domain = new AccountDomain({ store: sut.store, sync: sut.sync });
    const sync = domain.sync!;
    async function server(identity = ADA_GOOGLE): Promise<{ accountId: string; dp: Principal; deviceId: string }> {
      const { account } = await domain.signIn(identity);
      const dp = principal(account.id, 'device');
      await domain.observeSession(dp);
      const device = await domain.registerDevice(dp, LINUX_REPORT);
      return { accountId: account.id, dp, deviceId: device.id };
    }
    return { ...sut, raw: sut.sync, domain, sync, server };
  }

  describe(`sync conformance: ${name}`, () => {
    it('agencies: explicit, idempotent creation; names checked; the body names the path agency', async () => {
      const { sync, server, close } = await setup();
      const { accountId, dp } = await server();
      expect(await sync.listAgencies(accountId)).toEqual({ schema: 1, revision: 0, keysRevision: 0, agencies: [] });
      const first = await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      expect(first).toMatchObject({ created: true, agency: 'master' });
      const again = await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      expect(again).toEqual({ ...first, created: false });
      await sync.createAgency(dp, 'side-project', { schema: 1, agency: 'side-project' });
      const list = await sync.listAgencies(accountId);
      expect(list.agencies.map((a) => [a.agency, a.skills, a.keys])).toEqual([['master', 0, []], ['side-project', 0, []]]);
      expect(list.revision).toBe(2);
      await refused(sync.createAgency(dp, 'Bad_Name', { schema: 1, agency: 'Bad_Name' }), 'invalid_agency', 'name');
      await refused(sync.createAgency(dp, 'other', { schema: 1, agency: 'master' }), 'invalid_agency', 'agency');
      await refused(sync.createAgency(dp, 'other', { agency: 'other' }), 'invalid_agency', 'schema');
      await expectCode(sync.createAgency(principal(accountId, 'browser'), 'other', { schema: 1, agency: 'other' }), 'device_session_required');
      await close?.();
    });

    it('skills: a push needs the agency; last write wins without If-Match; files are replaced whole', async () => {
      const { sync, server, close } = await setup();
      const { accountId, dp, deviceId } = await server();
      await refused(sync.putSkill(dp, 'master', 'notes', null, skillBody('master', 'notes')), 'agency_unknown');
      await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      const one = await sync.putSkill(dp, 'master', 'notes', null, skillBody('master', 'notes', { 'SKILL.md': 'one', 'refs/a.md': 'a' }));
      expect(one.written).toBe(true);
      if (!one.written) throw new Error('unreachable');
      expect(one.value).toMatchObject({ agency: 'master', skill: 'notes', kind: 'authored', baseline: null, deleted: false, updated_by_device: deviceId });
      expect(one.value.files).toEqual([
        { path: 'SKILL.md', bytes: 3, sha256: '7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed' },
        { path: 'refs/a.md', bytes: 1, sha256: 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb' },
      ]);
      // Another server writes without If-Match: it wins, and the old file set is gone.
      const two = await sync.putSkill(dp, 'master', 'notes', null, skillBody('master', 'notes', { 'SKILL.md': 'two' }));
      if (!two.written) throw new Error('expected a write');
      expect(two.value.revision).toBeGreaterThan(one.value.revision);
      const got = await sync.getSkill(accountId, 'master', 'notes');
      expect(got.files).toEqual([{ path: 'SKILL.md', bytes: 3, sha256: two.value.files[0].sha256, content: 'two' }]);
      const list = await sync.listSkills(accountId, 'master', false);
      expect(list.revision).toBe(two.value.revision);
      expect(list.skills[0].files[0]).not.toHaveProperty('content');
      expect((await sync.listSkills(accountId, 'master', true)).skills[0].files[0].content).toBe('two');
      expect((await sync.listAgencies(accountId)).agencies).toEqual([{ agency: 'master', revision: two.value.revision, skills: 1, keys: [] }]);
      await close?.();
    });

    it('skills: If-Match lands over its revision only, and a 412 carries the current copy', async () => {
      const { sync, server, close } = await setup();
      const { dp } = await server();
      await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      const created = await sync.putSkill(dp, 'master', 'notes', '"0"', skillBody('master', 'notes'));
      if (!created.written) throw new Error('expected a write');
      const stale = await sync.putSkill(dp, 'master', 'notes', '"0"', skillBody('master', 'notes', { 'SKILL.md': 'late' }));
      expect(stale.written).toBe(false);
      if (stale.written) throw new Error('unreachable');
      expect(stale.current).toMatchObject({ revision: created.value.revision, files: [{ path: 'SKILL.md', content: '# notes\n' }] });
      const over = await sync.putSkill(dp, 'master', 'notes', `"${created.value.revision}"`, skillBody('master', 'notes', { 'SKILL.md': 'next' }));
      if (!over.written) throw new Error('expected a write');
      // A tag a proxy weakened names the same revision.
      expect((await sync.putSkill(dp, 'master', 'notes', `W/"${created.value.revision}"`, skillBody('master', 'notes'))).written).toBe(false);
      expect((await sync.putSkill(dp, 'master', 'notes', `W/"${over.value.revision}"`, skillBody('master', 'notes'))).written).toBe(true);
      for (const tag of ['W/1', 'w/"1"', '"x"', '1']) await expectCode(sync.putSkill(dp, 'master', 'notes', tag, skillBody('master', 'notes')), 'invalid_request');
      const del = await sync.deleteSkill(dp, 'master', 'notes', `"${created.value.revision}"`);
      expect(del.written).toBe(false);
      await close?.();
    });

    it('skills: a deletion leaves a tombstone that a later push revives', async () => {
      const { sync, server, close } = await setup();
      const { accountId, dp } = await server();
      await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      await sync.putSkill(dp, 'master', 'notes', null, skillBody('master', 'notes'));
      const gone = await sync.deleteSkill(dp, 'master', 'notes', null);
      if (!gone.written) throw new Error('expected a write');
      expect(gone.value).toMatchObject({ deleted: true, files: [] });
      expect(await sync.getSkill(accountId, 'master', 'notes')).toMatchObject({ deleted: true, files: [] });
      expect((await sync.listSkills(accountId, 'master', false)).skills.map((s) => [s.skill, s.deleted])).toEqual([['notes', true]]);
      expect((await sync.listAgencies(accountId)).agencies[0].skills).toBe(0);
      await expectCode(sync.deleteSkill(dp, 'master', 'never', null), 'not_found');
      await expectCode(sync.getSkill(accountId, 'master', 'never'), 'not_found');
      await expectCode(sync.getSkill(accountId, 'nowhere', 'notes'), 'agency_unknown');
      const back = await sync.putSkill(dp, 'master', 'notes', null, skillBody('master', 'notes'));
      if (!back.written) throw new Error('expected a write');
      expect(back.value.deleted).toBe(false);
      expect(back.value.revision).toBeGreaterThan(gone.value.revision);
      await close?.();
    });

    it('skills: names, paths, body/path match, text only, override baselines', async () => {
      const { sync, server, close } = await setup();
      const { dp } = await server();
      await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      const put = (skill: string, body: unknown) => sync.putSkill(dp, 'master', skill, null, body);
      await refused(put('synced', skillBody('master', 'synced')), 'invalid_skill', 'name');
      await refused(put('anthropic-skills-x', skillBody('master', 'anthropic-skills-x')), 'invalid_skill', 'name');
      // The skill registry's rule (isSkillName): no leading, trailing or doubled hyphen, no capital; at most 64 characters.
      for (const name of ['-notes', 'notes-', 'my--notes', 'Notes', 'a'.repeat(65)])
        await refused(put(name, skillBody('master', name)), 'invalid_skill', 'name');
      await refused(put('notes', skillBody('other', 'notes')), 'invalid_skill', 'agency');
      await refused(put('notes', skillBody('master', 'other')), 'invalid_skill', 'skill');
      await refused(put('notes', skillBody('master', 'notes', { 'README.md': 'x' })), 'invalid_skill', 'skill_md');
      for (const path of ['../SKILL.md', '/abs', 'a//b', 'a\\b', './x', 'a\ud800'])
        await refused(put('notes', skillBody('master', 'notes', { 'SKILL.md': 'x', [path]: 'y' })), 'invalid_skill', 'path');
      // A file cannot also be a folder; a name that only begins like another is fine.
      for (const [file, inside] of [['a', 'a/b'], ['a/b', 'a/b/c/d'], ['SKILL.md', 'SKILL.md/x']])
        await refused(put('notes', skillBody('master', 'notes', { 'SKILL.md': 'x', [inside]: 'y', [file]: 'z' })), 'invalid_skill', 'path_conflict');
      expect((await put('notes', skillBody('master', 'notes', { 'SKILL.md': 'x', 'a/b': 'y', 'a.md': 'z', 'a/bc': 'w' }))).written).toBe(true);
      await refused(put('notes', skillBody('master', 'notes', { 'SKILL.md': 'nul\u0000byte' })), 'invalid_skill', 'binary');
      await refused(put('notes', { ...skillBody('master', 'notes'), files: [{ path: 'SKILL.md', content: 'x', sha256: '00' }] }), 'invalid_skill', 'sha256');
      await refused(put('notes', skillBody('master', 'notes', undefined, { kind: 'override' })), 'invalid_skill', 'baseline');
      await refused(put('notes', skillBody('master', 'notes', undefined, { deleted: true })), 'invalid_skill', 'deleted');
      await refused(put('notes', skillBody('master', 'notes', undefined, { owner: 'x' })), 'invalid_skill', 'field');
      const baseline = { extension: 'agency-skills', source: `github:agency-agency/skills@${'a'.repeat(40)}`, path: 'skills/notes' };
      const ok = await put('notes', skillBody('master', 'notes', undefined, { kind: 'override', baseline }));
      expect(ok.written && ok.value).toMatchObject({ kind: 'override', baseline });
      await close?.();
    });

    it('skills: limits per file, per push and per account', async () => {
      const { sync, server, close } = await setup();
      const { dp } = await server();
      await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      const put = (skill: string, files: Record<string, string>) => sync.putSkill(dp, 'master', skill, null, skillBody('master', skill, files));
      await refused(put('big', { 'SKILL.md': 'x'.repeat(SKILL_FILE_MAX_BYTES + 1) }), 'payload_too_large', 'file');
      const half = 'y'.repeat(SKILL_FILE_MAX_BYTES - 1024);
      await refused(put('big', { 'SKILL.md': half, 'b.md': half, 'c.md': half }), 'payload_too_large', 'push');
      const perSkill = 2 * half.length;
      const fits = Math.floor(ACCOUNT_SKILLS_MAX_BYTES / perSkill);
      expect(perSkill).toBeLessThanOrEqual(SKILL_PUSH_MAX_BYTES);
      for (let i = 0; i < fits; i++) expect((await put(`s${i}`, { 'SKILL.md': half, 'b.md': half })).written).toBe(true);
      await refused(put('one-more', { 'SKILL.md': half, 'b.md': half }), 'payload_too_large', 'account');
      // Rewriting a skill counts its new text instead of its old.
      expect((await put('s0', { 'SKILL.md': half, 'b.md': half })).written).toBe(true);
      await close?.();
    });

    // The rows up to each limit come from the store itself, one write each; the last ones go through the domain.
    const NOW = '2026-12-10T00:00:00.000Z';
    const NO_LIMITS = { bytes: Number.MAX_SAFE_INTEGER, skills: Number.MAX_SAFE_INTEGER, files: Number.MAX_SAFE_INTEGER };
    const emptyFile = (path: string) => ({ path, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', bytes: 0, content: '' });
    const stored = (skill: string, files = [emptyFile('SKILL.md')]) =>
      ({ agency: 'master', skill, kind: 'authored' as const, baseline: null, updated_at: NOW, updated_by_device: null, files });

    it('limits: an account holds so many agencies; one it has is still answered', async () => {
      const { sync, server, raw, close } = await setup();
      const a = await server(ADA_GOOGLE);
      const b = await server(BRAM_GITHUB);
      const max = SYNC_ACCOUNT_LIMITS.agencies;
      for (let i = 0; i < max; i++) expect(await raw.createAgency(a.accountId, `a${i}`, NOW, max)).toBe(true);
      const e = await refused(sync.createAgency(a.dp, 'one-more', { schema: 1, agency: 'one-more' }), 'payload_too_large', 'agencies');
      expect(e.detail).toEqual({ limit: 'agencies', max });
      expect((await sync.createAgency(a.dp, 'a0', { schema: 1, agency: 'a0' })).created).toBe(false);
      expect((await sync.listAgencies(a.accountId)).agencies).toHaveLength(max);
      // Another account's rows do not count.
      expect((await sync.createAgency(b.dp, 'one-more', { schema: 1, agency: 'one-more' })).created).toBe(true);
      await close?.();
    }, 60_000);

    it('limits: an account holds so many skills, tombstones included; one it has can be rewritten, deleted and revived', async () => {
      const { sync, server, raw, close } = await setup();
      const { accountId, dp } = await server();
      const max = SYNC_ACCOUNT_LIMITS.skills;
      await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      await sync.createAgency(dp, 'side', { schema: 1, agency: 'side' });
      for (let i = 0; i < max; i++) expect(await raw.putSkill(accountId, stored(`s${i}`), null, NO_LIMITS)).toBe(true);
      const e = await refused(sync.putSkill(dp, 'side', 'one-more', null, skillBody('side', 'one-more')), 'payload_too_large', 'skills');
      expect(e.detail).toEqual({ limit: 'skills', max });
      expect((await sync.putSkill(dp, 'master', 's0', null, skillBody('master', 's0'))).written).toBe(true);
      expect((await sync.deleteSkill(dp, 'master', 's0', null)).written).toBe(true);
      await refused(sync.putSkill(dp, 'master', 'one-more', null, skillBody('master', 'one-more')), 'payload_too_large', 'skills');
      expect((await sync.putSkill(dp, 'master', 's0', null, skillBody('master', 's0'))).written).toBe(true);
      await close?.();
    }, 60_000);

    it('limits: empty files count too, so many over all live skills', async () => {
      const { sync, server, raw, close } = await setup();
      const { accountId, dp } = await server();
      const max = SYNC_ACCOUNT_LIMITS.skill_files;
      await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      const files = [emptyFile('SKILL.md'), ...Array.from({ length: 127 }, (_, i) => emptyFile(`f${i}`))];
      for (let i = 0; i < max / files.length; i++) expect(await raw.putSkill(accountId, stored(`s${i}`, files), null, NO_LIMITS)).toBe(true);
      expect(await raw.skillTotals(accountId)).toEqual({ skills: max / files.length, files: max });
      const e = await refused(sync.putSkill(dp, 'master', 'one-more', null, skillBody('master', 'one-more')), 'payload_too_large', 'skill_files');
      expect(e.detail).toEqual({ limit: 'skill_files', max });
      // A rewrite counts the skill's new files instead of its old ones, and leaves room.
      expect((await sync.putSkill(dp, 'master', 's0', null, skillBody('master', 's0'))).written).toBe(true);
      expect((await sync.putSkill(dp, 'master', 'one-more', null, skillBody('master', 'one-more'))).written).toBe(true);
      await close?.();
    }, 60_000);

    it('limits: an account holds so many keys, tombstones included; one it has can be rewritten, deleted and revived', async () => {
      const { sync, server, raw, close } = await setup();
      const { accountId, dp } = await server();
      const max = SYNC_ACCOUNT_LIMITS.keys;
      const { iv, ct } = keyBody('K');
      for (let i = 0; i < max; i++) expect(await raw.putKey(accountId, { name: `K${i}`, alg: 'A256GCM', iv, ct }, NOW, max)).toBe(true);
      const before = await sync.getKeys(dp);
      const e = await refused(sync.putKey(dp, 'ONE_MORE', keyBody('ONE_MORE')), 'payload_too_large', 'keys');
      expect(e.detail).toEqual({ limit: 'keys', max });
      expect(await sync.getKeys(dp)).toEqual(before);
      expect((await sync.putKey(dp, 'K0', keyBody('K0'))).revision).toBe(before.revision + 1);
      await sync.deleteKey(dp, 'K0');
      await refused(sync.putKey(dp, 'ONE_MORE', keyBody('ONE_MORE')), 'payload_too_large', 'keys');
      await sync.putKey(dp, 'K0', keyBody('K0'));
      expect((await sync.getKeys(dp)).keys.filter((k) => !k.deleted)).toHaveLength(max);
      await close?.();
    }, 60_000);

    it('keys: ciphertext records, the vault over If-Match, assignments of live keys only', async () => {
      const { sync, server, close } = await setup();
      const { accountId, dp } = await server();
      expect(await sync.getKeys(dp)).toEqual({ schema: 1, revision: 0, vault: null, keys: [] });
      const v = await sync.putVault(dp, '"0"', vaultBody());
      expect(v.written).toBe(true);
      expect((await sync.putVault(dp, '"0"', vaultBody())).written).toBe(false); // a second machine's data key never replaces the first
      await refused(sync.putVault(dp, null, { schema: 1, wraps: [{ kind: 'server', ct: 'AA==' }] }), 'invalid_key', 'wrap_reserved');
      const future = { schema: 1, wraps: [...vaultBody().wraps, { kind: 'hardware', blob: 'opaque' }] };
      expect((await sync.putVault(dp, null, future)).written).toBe(true);
      expect((await sync.getKeys(dp)).vault).toEqual(future);
      const r1 = await sync.putKey(dp, 'OPENAI_API_KEY', keyBody('OPENAI_API_KEY'));
      await sync.putKey(dp, 'anthropic.key', keyBody('anthropic.key'));
      for (const name of ['vault', '.', '..']) await refused(sync.putKey(dp, name, keyBody(name)), 'invalid_key', 'name');
      for (const name of ['vault', '.', '..']) await refused(sync.deleteKey(dp, name), 'invalid_key', 'name');
      await refused(sync.putKey(dp, 'X', keyBody('Y')), 'invalid_key', 'name');
      await refused(sync.putKey(dp, 'X', { ...keyBody('X'), iv: b64(16) }), 'invalid_key', 'iv');
      await refused(sync.putKey(dp, 'X', keyBody('X', KEY_CT_MAX_BYTES + 1)), 'payload_too_large', 'ct');
      const keys = await sync.getKeys(dp);
      expect(keys.revision).toBeGreaterThan(r1.revision);
      expect(keys.keys.map((k) => [k.name, k.deleted, k.alg])).toEqual([['OPENAI_API_KEY', false, 'A256GCM'], ['anthropic.key', false, 'A256GCM']]);
      await sync.createAgency(dp, 'master', { schema: 1, agency: 'master' });
      await refused(sync.assignKeys(dp, 'nowhere', { schema: 1, agency: 'nowhere', keys: [] }), 'agency_unknown');
      await refused(sync.assignKeys(dp, 'master', { schema: 1, agency: 'master', keys: ['NOPE'] }), 'key_unknown');
      await sync.assignKeys(dp, 'master', { schema: 1, agency: 'master', keys: ['anthropic.key', 'OPENAI_API_KEY'] });
      expect((await sync.listAgencies(accountId)).agencies[0].keys).toEqual(['OPENAI_API_KEY', 'anthropic.key']);
      // Deleting a key tombstones it and takes it out of every assignment.
      const before = await sync.listAgencies(accountId);
      await sync.deleteKey(dp, 'OPENAI_API_KEY');
      const after = await sync.listAgencies(accountId);
      expect(after.agencies[0].keys).toEqual(['anthropic.key']);
      expect(after.keysRevision).toBeGreaterThan(before.keysRevision);
      expect((await sync.getKeys(dp)).keys[0]).toMatchObject({ name: 'OPENAI_API_KEY', deleted: true, iv: '', ct: '' });
      await refused(sync.assignKeys(dp, 'master', { schema: 1, agency: 'master', keys: ['OPENAI_API_KEY'] }), 'key_unknown');
      await sync.deleteKey(dp, 'OPENAI_API_KEY'); // again: nothing changes
      await expectCode(sync.deleteKey(dp, 'never'), 'not_found');
      await expectCode(sync.getKeys(principal(accountId, 'browser')), 'device_session_required');
      await close?.();
    });

    it('takeover: an account holding only an agency or a key is not offered as empty', async () => {
      const { domain, sync, close } = await setup();
      const { account: held } = await domain.signIn(ADA_GOOGLE);
      const { account: other } = await domain.signIn(BRAM_GITHUB);
      expect((await domain.takeoverCheck(other.id, 'google', ADA_GOOGLE.subject)).refusal).toBeNull();
      await sync.putKey(principal(held.id, 'device'), 'K', keyBody('K'));
      expect((await domain.takeoverCheck(other.id, 'google', ADA_GOOGLE.subject)).refusal).toBe('account_not_empty');
      await close?.();
    });

    it('isolation: another account sees none of it', async () => {
      const { sync, server, close } = await setup();
      const a = await server(ADA_GOOGLE);
      const b = await server(BRAM_GITHUB);
      await sync.createAgency(a.dp, 'master', { schema: 1, agency: 'master' });
      await sync.putSkill(a.dp, 'master', 'notes', null, skillBody('master', 'notes'));
      await sync.putKey(a.dp, 'K', keyBody('K'));
      expect((await sync.listAgencies(b.accountId)).agencies).toEqual([]);
      await expectCode(sync.getSkill(b.accountId, 'master', 'notes'), 'agency_unknown');
      await expectCode(sync.putSkill(b.dp, 'master', 'notes', null, skillBody('master', 'notes')), 'agency_unknown');
      expect((await sync.getKeys(b.dp)).keys).toEqual([]);
      await expectCode(sync.deleteKey(b.dp, 'K'), 'not_found');
      // Bram's own master is a different agency.
      await sync.createAgency(b.dp, 'master', { schema: 1, agency: 'master' });
      expect((await sync.listSkills(b.accountId, 'master', false)).skills).toEqual([]);
      await close?.();
    });

    it('isolation: two accounts with the same names keep their own vault, ciphertext and assignments', async () => {
      const { sync, server, close } = await setup();
      const a = await server(ADA_GOOGLE);
      const b = await server(BRAM_GITHUB);
      for (const s of [a, b]) {
        await sync.putVault(s.dp, '"0"', vaultBody());
        await sync.putKey(s.dp, 'K', keyBody('K'));
        await sync.createAgency(s.dp, 'master', { schema: 1, agency: 'master' });
        await sync.assignKeys(s.dp, 'master', { schema: 1, agency: 'master', keys: ['K'] });
      }
      const before = { keys: await sync.getKeys(b.dp), agencies: await sync.listAgencies(b.accountId) };
      // Every write on Ada's side, over names Bram has too.
      await sync.putKey(a.dp, 'K', { ...keyBody('K'), ct: 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB' });
      await sync.putKey(a.dp, 'ONLY_ADA', keyBody('ONLY_ADA'));
      await expectCode(sync.assignKeys(b.dp, 'master', { schema: 1, agency: 'master', keys: ['ONLY_ADA'] }), 'key_unknown');
      await sync.putVault(a.dp, null, { schema: 1, wraps: [{ kind: 'device-approval', blob: 'Zm9v' }] });
      await sync.assignKeys(a.dp, 'master', { schema: 1, agency: 'master', keys: [] });
      await sync.deleteKey(a.dp, 'K');
      expect({ keys: await sync.getKeys(b.dp), agencies: await sync.listAgencies(b.accountId) }).toEqual(before);
      await close?.();
    });

    it('account lifecycle: an agency, skill or key keeps an account from being empty; deletion takes every row', async () => {
      const sut = await setup();
      if (!sut.cascades) return void (await sut.close?.());
      const { sync, store, domain, server, raw } = sut;
      // Each account's only server is removed, so only its sync rows can hold it.
      const b = await server(BRAM_GITHUB);
      await sync.putKey(b.dp, 'K', keyBody('K'));
      await domain.revokeDevice(b.accountId, b.deviceId);
      expect(await store.deleteEmptyAccountCascade(b.accountId)).toBeNull();
      const c = await server({ ...ADA_GOOGLE, subject: '100000000000000000099' });
      await sync.createAgency(c.dp, 'master', { schema: 1, agency: 'master' });
      await sync.putSkill(c.dp, 'master', 'notes', null, skillBody('master', 'notes'));
      await sync.putVault(c.dp, null, vaultBody());
      await sync.putKey(c.dp, 'K', keyBody('K'));
      await sync.assignKeys(c.dp, 'master', { schema: 1, agency: 'master', keys: ['K'] });
      await domain.revokeDevice(c.accountId, c.deviceId);
      expect(await store.deleteEmptyAccountCascade(c.accountId)).toBeNull();
      await domain.deleteAccount(c.accountId);
      expect(await sync.listAgencies(c.accountId)).toEqual({ schema: 1, revision: 0, keysRevision: 0, agencies: [] });
      expect(await raw.getKeys(c.accountId)).toEqual({ schema: 1, revision: 0, vault: null, keys: [] });
      expect(await raw.getSkill(c.accountId, 'master', 'notes')).toBeNull();
      await sut.close?.();
    });
  });
}
