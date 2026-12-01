// Opt-in real PostgreSQL races. Every fixture owns a disposable database, with independent pools
// (max 10 connections each); no in-process domain queue is shared between the two service instances.
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Account } from '@cordis-accounts/contracts';
import { mockProviders } from '@cordis-accounts/auth';
import { AccountDomain, ServiceFeatures, buildSnapshotUpload, opaqueId, type SigningKeyRecord } from '@cordis-accounts/domain';
import { ADA_GOOGLE, LINUX_REPORT, principal } from '@cordis-accounts/domain/conformance';
import { startMocks, type Mocks } from '@cordis-accounts/mock-providers';
import { DbBlobStore } from '../src/blobs.ts';
import { openDatabase, type OpenDatabase } from '../src/db.ts';
import { migrateDomain } from '../src/schema.ts';
import { startServer, type RunningServer } from '../src/server.ts';
import { KyselyAccountStore } from '../src/store.ts';
import { postgresDatabase } from './postgres.ts';

const CONTENDERS = 12;
const ROUNDS = 5;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function reached(promise: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('PostgreSQL contention barrier was not reached')), 10_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

async function independentPools(label: string) {
  const fixture = await postgresDatabase(label);
  const pools: OpenDatabase[] = [];
  const close = async () => {
    const results = await Promise.allSettled(pools.map((pool) => pool.close()));
    await fixture.close();
    const failed = results.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  };
  try {
    if (fixture.config.kind !== 'postgres') throw new Error('This suite requires PostgreSQL');
    pools.push(await openDatabase({ ...fixture.config, max: 10 }));
    await migrateDomain(pools[0].db, pools[0].family);
    pools.push(await openDatabase({ ...fixture.config, max: 10 }));
    const stores = pools.map((pool) => new KyselyAccountStore(pool.db));
    const domains = stores.map((store, i) => new AccountDomain({ store, blobs: new DbBlobStore(pools[i].db) }));
    return { pools, stores, domains, close };
  } catch (error) { await close(); throw error; }
}

async function signingKey(): Promise<SigningKeyRecord> {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const kid = opaqueId('key');
  return {
    kid, createdAt: new Date().toISOString(),
    publicJwk: { ...await crypto.subtle.exportKey('jwk', keys.publicKey), kid, alg: 'ES256', use: 'sig' },
    privateJwk: { ...await crypto.subtle.exportKey('jwk', keys.privateKey), kid, alg: 'ES256', use: 'sig' },
  };
}

class Browser {
  readonly cookies = new Map<string, string>();
  store(response: Response) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const equal = pair.indexOf('=');
      const name = pair.slice(0, equal), value = pair.slice(equal + 1);
      if (!value || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header() { return [...this.cookies].map(([key, value]) => `${key}=${value}`).join('; '); }
}

async function request(server: RunningServer, browser: Browser, path: string, body?: unknown) {
  const response = await fetch(new URL(path, server.url), {
    method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
    headers: { origin: server.url, cookie: browser.header(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  browser.store(response);
  return response;
}

async function authenticate(server: RunningServer, mocks: Mocks, browser: Browser, provider: 'google' | 'github', linking: boolean) {
  const response = await request(server, browser, linking ? '/api/auth/link-social' : '/api/auth/sign-in/social', { provider, callbackURL: '/' });
  expect(response.status, await response.clone().text()).toBe(200);
  const { url } = await response.json() as { url: string };
  const authorize = new URL(url);
  expect(authorize.origin).toBe(provider === 'google' ? mocks.google.issuer : mocks.github.url);
  authorize.searchParams.set('user', 'ada');
  const redirect = await fetch(authorize, { redirect: 'manual' });
  expect(redirect.status).toBe(302);
  const callback = new URL(redirect.headers.get('location')!);
  expect(callback.origin).toBe(server.url);
  const done = await request(server, browser, callback.pathname + callback.search);
  expect(done.status).toBe(302);
  expect(done.headers.get('location')).not.toContain('error');
}

describe.skipIf(!process.env.CA_TEST_POSTGRES_URL)('real PostgreSQL concurrency across independent pools', () => {
  it('concurrent HTTP unlinks across two service instances retain the final provider in both auth and domain tables', async () => {
    const fixture = await postgresDatabase('unlink-concurrency');
    const servers: RunningServer[] = [];
    let mocks: Mocks | undefined;
    try {
      mocks = await startMocks();
      const secret = randomBytes(32).toString('base64url');
      for (let i = 0; i < 2; i++) servers.push(await startServer({
        host: '127.0.0.1', port: 0, database: fixture.config, blobs: { kind: 'db' }, secret,
        providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
        webhookRetryIntervalMs: 0,
      }));
      expect(servers[0].service.db.db).not.toBe(servers[1].service.db.db);
      const browser = new Browser();
      await authenticate(servers[0], mocks, browser, 'google', false);
      await authenticate(servers[0], mocks, browser, 'github', true);
      const account = Account.parse(await (await request(servers[0], browser, '/v1/me')).json());
      expect(Account.parse(await (await request(servers[1], browser, '/v1/me')).json()).id).toBe(account.id);

      for (let round = 0; round < ROUNDS; round++) {
        const links = await servers[0].service.store.listLinks(account.id);
        expect(links.map((link) => link.provider).sort()).toEqual(['github', 'google']);
        const bothRead = gate();
        const observed = new Set<number>();
        // Force both domains past their initial two-link read. Only the durable account-row lock
        // can protect the last provider after this point; each instance's JS queue is independent.
        const spies = servers.map((server, index) => {
          const original = server.service.store.listLinks.bind(server.service.store);
          return vi.spyOn(server.service.store, 'listLinks').mockImplementation(async (id) => {
            const result = await original(id);
            if (id === account.id) {
              expect(result).toHaveLength(2);
              observed.add(index);
              if (observed.size === 2) bothRead.release();
              await reached(bothRead.promise);
            }
            return result;
          });
        });
        let removed: 'google' | 'github';
        try {
          const responses = await Promise.all(servers.map((server, index) => request(server, browser, `/v1/me/links/${links[index].id}/unlink`, {})));
          expect(observed.size).toBe(2);
          expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
          const winner = responses.findIndex((response) => response.status === 200);
          removed = links[winner].provider;
          expect(await responses[1 - winner].json()).toEqual({ error: 'last_link' });
        } finally { bothRead.release(); for (const spy of spies) spy.mockRestore(); }

        const survivors = await servers[1].service.store.listLinks(account.id);
        expect(survivors).toHaveLength(1);
        const context = await servers[0].service.auth.$context;
        const authLinks = await context.internalAdapter.findAccounts(account.id) as Array<{ id: string; providerId: string }>;
        expect(authLinks.map((link) => [link.id, link.providerId])).toEqual([[survivors[0].id, survivors[0].provider]]);
        const last = await request(servers[round % 2], browser, '/api/auth/unlink-account', { accountId: survivors[0].id });
        expect(last.status).toBe(409);
        expect(await last.json()).toEqual({ error: 'last_link' });
        if (round + 1 < ROUNDS) await authenticate(servers[0], mocks, browser, removed!, true);
      }
    } finally {
      const closed = await Promise.allSettled(servers.map((server) => server.close()));
      try { await mocks?.stop(); }
      finally { await fixture.close(); }
      const failed = closed.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    }
  }, 90_000);

  it('twelve same-parent If-Match snapshot writers have exactly one winner, with no losing snapshots or blobs', async () => {
    const fixture = await independentPools('snapshot-concurrency');
    try {
      const { account } = await fixture.domains[0].signIn(ADA_GOOGLE);
      const session = principal(account.id, 'device');
      const device = await fixture.domains[0].registerDevice(session, LINUX_REPORT);
      let head: string | null = null;
      for (let round = 0; round < ROUNDS; round++) {
        const uploads = await Promise.all(Array.from({ length: CONTENDERS }, (_, writer) => buildSnapshotUpload({
          accountId: account.id, deviceId: device.id, parentId: head,
          files: { 'profiles/default/package.json': JSON.stringify({ name: `round-${round}-writer-${writer}` }) },
        })));
        const allReady = gate();
        let attempted = 0;
        const spies = fixture.stores.map((store) => {
          const original = store.putSnapshotIfHead.bind(store);
          return vi.spyOn(store, 'putSnapshotIfHead').mockImplementation(async (snapshot, expected) => {
            if (++attempted === CONTENDERS) allReady.release();
            await reached(allReady.promise);
            return original(snapshot, expected);
          });
        });
        try {
          const results = await Promise.allSettled(uploads.map((upload, index) => fixture.domains[index % 2].putSnapshot(session, upload, `"${head ?? ''}"`)));
          expect(attempted).toBe(CONTENDERS);
          const winners = results.filter((result) => result.status === 'fulfilled');
          expect(winners).toHaveLength(1);
          head = winners[0].status === 'fulfilled' ? winners[0].value.id : null;
          for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'precondition_failed', detail: { head } });
          expect(await fixture.stores[0].getHead(account.id)).toBe(head);
          expect(await fixture.stores[1].getHead(account.id)).toBe(head);
          expect(await fixture.stores[0].listSnapshots(account.id)).toHaveLength(round + 1);
          expect(await fixture.pools[1].db.selectFrom('ca_blob').select('key').execute()).toHaveLength(round + 1);
          expect(await fixture.domains[1].getSnapshot(account.id, head!)).toMatchObject({ id: head });
        } finally { allReady.release(); for (const spy of spies) spy.mockRestore(); }
      }
    } finally { await fixture.close(); }
  }, 90_000);

  it('initialization and repeated twelve-way signing-key rotation use one CAS winner across pools', async () => {
    const fixture = await independentPools('signing-concurrency');
    try {
      const allEmpty = gate();
      let emptyReads = 0;
      const spies = fixture.stores.map((store) => {
        const original = store.getActiveSigningKey.bind(store);
        return vi.spyOn(store, 'getActiveSigningKey').mockImplementation(async () => {
          const key = await original();
          if (key === null) {
            if (++emptyReads === CONTENDERS) allEmpty.release();
            await reached(allEmpty.promise);
          }
          return key;
        });
      });
      let features: ServiceFeatures[];
      try {
        features = await Promise.all(Array.from({ length: CONTENDERS }, (_, index) => ServiceFeatures.create({
          domain: fixture.domains[index % 2], services: [{ name: 'sync' }], issuer: 'http://127.0.0.1:4800', attachSink: false,
        })));
        expect(emptyReads).toBe(CONTENDERS);
      } finally { allEmpty.release(); for (const spy of spies) spy.mockRestore(); }
      expect((await fixture.stores[0].listSigningKeys()).map((key) => key.kid)).toHaveLength(1);
      expect(new Set(features!.map((feature) => feature.jwks().keys[0].kid)).size).toBe(1);
      const { account } = await fixture.domains[0].signIn(ADA_GOOGLE);
      const session = principal(account.id, 'browser');
      const oldToken = await features![0].issueServiceToken(session, 'sync');
      for (let round = 0; round < ROUNDS; round++) {
        const expected = (await fixture.stores[0].getActiveSigningKey())!.kid;
        const candidates = await Promise.all(Array.from({ length: CONTENDERS }, () => signingKey()));
        const results = await Promise.all(candidates.map((candidate, index) => fixture.stores[index % 2].rotateSigningKey(candidate, expected)));
        expect(results.filter(Boolean)).toHaveLength(1);
        const winner = candidates[results.findIndex(Boolean)].kid;
        expect((await fixture.stores[0].getActiveSigningKey())?.kid).toBe(winner);
        expect((await fixture.stores[1].getActiveSigningKey())?.kid).toBe(winner);
        expect((await fixture.stores[1].listSigningKeys()).map((key) => key.kid)).toHaveLength(round + 2);
        await features![1].refreshSigningKeys();
        expect(features![1].jwks().keys.map((key) => key.kid)).toContain(winner);
        expect(features![1].jwks().keys.every((key) => !('d' in key))).toBe(true);
        await expect(features![1].verifyServiceToken(oldToken.token, 'sync')).resolves.toMatchObject({ accountId: account.id });
        const currentToken = await features![1].issueServiceToken(session, 'sync');
        await expect(features![0].verifyServiceToken(currentToken.token, 'sync')).resolves.toMatchObject({ accountId: account.id });
      }
    } finally { await fixture.close(); }
  }, 90_000);
});
