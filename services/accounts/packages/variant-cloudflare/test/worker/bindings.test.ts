// R2 blob round trip, D1 dialect basics and atomic batch behaviour, inside workerd.
import { describe, expect, it } from 'vitest';
import { Kysely, sql } from 'kysely';
import { D1Dialect, runBatch } from '../../src/d1-dialect.ts';
import { D1AccountStore } from '../../src/d1-store.ts';
import { R2BlobStore } from '../../src/r2-blobs.ts';
import { freshDb, testEnv } from './helpers.ts';

describe('R2BlobStore', () => {
  it('round-trips arbitrary bytes, reports a miss as null, deletes', async () => {
    await freshDb();
    const blobs = new R2BlobStore(testEnv.BLOBS as never);
    const bytes = new Uint8Array(70_000);
    for (let i = 0; i < bytes.length; i += 65_536) crypto.getRandomValues(bytes.subarray(i, i + 65_536));
    bytes[0] = 0;
    bytes[1] = 255;
    await blobs.put('acct_x/snap_y', bytes);
    const back = await blobs.get('acct_x/snap_y');
    expect(back).toBeInstanceOf(Uint8Array);
    expect(back!.byteLength).toBe(bytes.byteLength);
    expect(Buffer.from(back!).equals(Buffer.from(bytes))).toBe(true);
    // stored under the prefix, as an opaque octet stream
    const raw = await testEnv.BLOBS.get('snapshots/acct_x/snap_y');
    expect(raw?.httpMetadata?.contentType).toBe('application/octet-stream');
    expect(await blobs.get('acct_x/missing')).toBeNull();
    await blobs.delete('acct_x/snap_y');
    expect(await blobs.get('acct_x/snap_y')).toBeNull();
    await blobs.delete('acct_x/snap_y'); // idempotent
  });
});

describe('D1Dialect', () => {
  it('runs Kysely queries on D1 and refuses interactive transactions', async () => {
    await freshDb();
    const db = new Kysely<{ ca_accounts: { id: string; data: string } }>({ dialect: new D1Dialect({ database: testEnv.DB as never }) });
    const ins = await db.insertInto('ca_accounts').values({ id: 'acct_a', data: '{}' }).executeTakeFirst();
    expect(ins.numInsertedOrUpdatedRows).toBe(1n);
    expect(await db.selectFrom('ca_accounts').selectAll().execute()).toEqual([{ id: 'acct_a', data: '{}' }]);
    await expect(db.transaction().execute(async () => 1)).rejects.toThrow(/interactive transactions/);
  });

  it('runBatch is all-or-nothing', async () => {
    await freshDb();
    const db = new Kysely<{ ca_accounts: { id: string; data: string } }>({ dialect: new D1Dialect({ database: testEnv.DB as never }) });
    await expect(
      runBatch(testEnv.DB as never, [
        db.insertInto('ca_accounts').values({ id: 'acct_b', data: '{}' }).compile(),
        sql`INSERT INTO ca_accounts (id, data) VALUES (${'acct_b'}, ${'{}'})`.compile(db), // PK clash
      ]),
    ).rejects.toThrow();
    expect(await db.selectFrom('ca_accounts').selectAll().execute()).toEqual([]);
  });

  it('putSnapshotIfHead against D1: a stale expected head neither inserts nor moves the head', async () => {
    await freshDb();
    const store = new D1AccountStore(testEnv.DB as never);
    const acct = 'acct_0000000000000000000000000a';
    await store.createAccount({ id: acct, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'Ada Fixture' });
    const rec = (id: string, parentId: string | null) => ({
      id,
      accountId: acct,
      parentId,
      manifest: {} as never,
      createdByDeviceId: 'dev_x',
      createdAt: '2026-11-04T22:00:00.000Z',
      bytes: 0,
      blobKey: `${acct}/${id}`,
    });
    expect(await store.putSnapshotIfHead(rec('snap_1', null), null)).toEqual({ ok: true });
    expect(await store.putSnapshotIfHead(rec('snap_2', null), null)).toEqual({ ok: false, head: 'snap_1' });
    expect(await store.getSnapshot('snap_2')).toBeNull();
    expect(await store.putSnapshotIfHead(rec('snap_3', 'snap_1'), 'snap_x')).toEqual({ ok: false, head: 'snap_1' });
    expect(await store.putSnapshotIfHead(rec('snap_3', 'snap_1'), 'snap_1')).toEqual({ ok: true });
    expect(await store.getHead(acct)).toBe('snap_3');
  });
});
