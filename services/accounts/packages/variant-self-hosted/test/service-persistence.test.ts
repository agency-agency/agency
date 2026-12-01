import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountDomain, ServiceFeatures } from '@cordis-accounts/domain';
import { ADA_GOOGLE, BRAM_GITHUB, principal } from '@cordis-accounts/domain/conformance';
import { runServiceConformance, TestClock } from '@cordis-accounts/domain/service-conformance';
import { openDatabase, type DatabaseConfig, type OpenDatabase } from '../src/db.ts';
import { DbBlobStore } from '../src/blobs.ts';
import { migrateDomain, truncateDomain } from '../src/schema.ts';
import { KyselyAccountStore } from '../src/store.ts';
import { postgresDatabase } from './postgres.ts';

let pglite: OpenDatabase;
let postgres: OpenDatabase | undefined;
let postgresFixture: Awaited<ReturnType<typeof postgresDatabase>> | undefined;
const realPostgres = process.env.CA_TEST_POSTGRES_URL !== undefined;
beforeAll(async () => {
  pglite = await openDatabase({ kind: 'pglite' });
  await migrateDomain(pglite.db, pglite.family);
  if (realPostgres) {
    postgresFixture = await postgresDatabase('service-conformance');
    postgres = await openDatabase(postgresFixture.config);
    await migrateDomain(postgres.db, postgres.family);
  }
}, 60_000);
afterAll(async () => {
  try { await pglite?.close(); }
  finally {
    try { await postgres?.close(); }
    finally { await postgresFixture?.close(); }
  }
});

runServiceConformance('Kysely + PGlite (Postgres)', async () => {
  await truncateDomain(pglite.db);
  return { store: new KyselyAccountStore(pglite.db), blobs: new DbBlobStore(pglite.db) };
});
runServiceConformance('Kysely + node:sqlite', async () => {
  const database = await openDatabase({ kind: 'sqlite', path: ':memory:' });
  await migrateDomain(database.db, database.family);
  return { store: new KyselyAccountStore(database.db), blobs: new DbBlobStore(database.db), close: () => database.close() };
});
if (realPostgres) {
  runServiceConformance('Kysely + real PostgreSQL', async () => {
    await truncateDomain(postgres!.db);
    return { store: new KyselyAccountStore(postgres!.db), blobs: new DbBlobStore(postgres!.db) };
  });
}

const backends: Array<DatabaseConfig['kind']> = ['sqlite', 'pglite'];
if (realPostgres) backends.push('postgres');

describe.each(backends)('%s durable persistence', (kind) => {
  it('reopens sessions, slots, key rotation and a pending deletion delivery without losing history', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ca-service-persistence-'));
    let config: DatabaseConfig;
    let fixture: Awaited<ReturnType<typeof postgresDatabase>> | undefined;
    const clock = new TestClock();
    let database: OpenDatabase | undefined;
    const start = async (status: number) => {
      database = await openDatabase(config);
      await migrateDomain(database.db, database.family);
      const store = new KyselyAccountStore(database.db);
      const domain = new AccountDomain({ store, blobs: new DbBlobStore(database.db), clock: clock.now, sessionVersion: 3 });
      const features = await ServiceFeatures.create({
        domain, issuer: 'http://127.0.0.1:4800', services: [{ name: 'sync', deletionWebhookUrl: 'http://127.0.0.1:9/hook' }],
        fetch: async () => new Response(null, { status }), webhooks: { baseDelayMs: 1000 },
      });
      return { store, domain, features };
    };
    try {
      config = kind === 'postgres'
        ? (fixture = await postgresDatabase('service-persistence')).config
        : kind === 'sqlite' ? { kind, path: join(root, 'accounts.sqlite') } : { kind, dataDir: join(root, 'postgres') };
      const first = await start(503);
      const { account } = await first.domain.signIn(ADA_GOOGLE);
      const { account: deleted } = await first.domain.signIn(BRAM_GITHUB);
      const session = { ...principal(account.id, 'browser'), userAgent: 'Synthetic Linux test agent' };
      const token = await first.features.issueServiceToken(session, 'sync');
      const initialKid = first.features.jwks().keys[0].kid;
      await first.features.putKeySlot(account.id, 'sync', 'primary', btoa('x'.repeat(24)));
      await first.features.putKeySlot(account.id, 'sync', 'primary', btoa('y'.repeat(24)));
      await first.features.putKeySlot(deleted.id, 'sync', 'primary', btoa('z'.repeat(24)));
      await first.domain.deleteAccount(deleted.id);
      const [delivery] = await first.features.listDeliveries();
      expect(delivery).toMatchObject({ state: 'pending', accountId: deleted.id, attempts: [{ status: 503 }] });
      const rotated = await first.features.rotateSigningKeys();
      await database!.close();
      database = undefined;

      const second = await start(204);
      expect(await second.store.getSession(session.sessionId)).toMatchObject({ version: 3, userAgent: session.userAgent });
      expect(await second.features.getKeySlot(account.id, 'sync', 'primary')).toMatchObject({ serialNumber: 2, keyMaterial: btoa('y'.repeat(24)) });
      expect(await second.store.listKeySlots(deleted.id)).toEqual([]);
      expect(second.features.jwks().keys.map((key) => key.kid).sort()).toEqual([initialKid, rotated.kid].sort());
      expect(second.features.jwks().keys.every((key) => !('d' in key))).toBe(true);
      await expect(second.features.verifyServiceToken(token.token, 'sync')).resolves.toMatchObject({ accountId: account.id });
      expect((await second.store.getActiveSigningKey())?.kid).toBe(rotated.kid);
      expect(await second.features.deliverDue()).toEqual({ attempted: 0, delivered: 0, failed: 0 });
      clock.advance(1000);
      expect(await second.features.deliverDue()).toEqual({ attempted: 1, delivered: 1, failed: 0 });
      expect(await second.store.getDelivery(delivery.id)).toMatchObject({ state: 'delivered', attempts: [{ status: 503 }, { status: 204 }] });
      await second.domain.deleteAccount(account.id);
      await expect(second.features.verifyServiceToken(token.token, 'sync')).rejects.toMatchObject({ code: 'invalid_token' });
      expect(await second.store.listSigningKeys()).toHaveLength(2);
    } finally {
      try { await database?.close(); }
      finally {
        try { await fixture?.close(); }
        finally { rmSync(root, { recursive: true, force: true }); }
      }
    }
  }, 60_000);
});
