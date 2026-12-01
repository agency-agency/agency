// KyselyWaitlistStore and schema migration 5 on node:sqlite and PGlite.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { openDatabase, type OpenDatabase } from '../src/db.ts';
import { CA_TABLES, SCHEMA_VERSION, migrateDomain, truncateDomain } from '../src/schema.ts';
import { KyselyWaitlistStore } from '../src/waitlist.ts';

const dirs: string[] = [];
const opened: OpenDatabase[] = [];
afterAll(async () => {
  for (const d of opened) await d.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function sqlite(): Promise<OpenDatabase> {
  const dir = mkdtempSync(join(tmpdir(), 'ca-waitlist-'));
  dirs.push(dir);
  const d = await openDatabase({ kind: 'sqlite', path: join(dir, 'accounts.sqlite') });
  opened.push(d);
  await migrateDomain(d.db, d.family);
  return d;
}
async function pglite(): Promise<OpenDatabase> {
  const d = await openDatabase({ kind: 'pglite' });
  opened.push(d);
  await migrateDomain(d.db, d.family);
  return d;
}

describe('schema', () => {
  it('migration 5 adds ca_waitlist and lists it for truncation', () => {
    expect(SCHEMA_VERSION).toBe(5);
    expect(CA_TABLES).toContain('ca_waitlist');
  });
});

describe.each([['node:sqlite', sqlite], ['PGlite', pglite]] as const)('KyselyWaitlistStore on %s', (_name, open) => {
  it('adds once, keeps the first time, reports exists, and truncates', async () => {
    const d = await open();
    const store = new KyselyWaitlistStore(d.db);
    expect(await store.add({ email: 'shared-person@example.invalid', createdAt: '2026-11-16T08:00:00.000Z' })).toBe('added');
    expect(await store.add({ email: 'shared-person@example.invalid', createdAt: '2026-11-17T08:00:00.000Z' })).toBe('exists');
    const rows = await sql<{ email: string; created_at: string }>`select email, created_at from ca_waitlist`.execute(d.db);
    expect(rows.rows).toEqual([{ email: 'shared-person@example.invalid', created_at: '2026-11-16T08:00:00.000Z' }]);
    await truncateDomain(d.db);
    expect((await sql`select email from ca_waitlist`.execute(d.db)).rows).toEqual([]);
  }, 30_000);

  it('concurrent joins of one address report added exactly once', async () => {
    const d = await open();
    const store = new KyselyWaitlistStore(d.db);
    const results = await Promise.all(Array.from({ length: 5 }, () => store.add({ email: 'other-person@example.invalid', createdAt: new Date().toISOString() })));
    expect(results.filter((r) => r === 'added')).toHaveLength(1);
  }, 30_000);
});
