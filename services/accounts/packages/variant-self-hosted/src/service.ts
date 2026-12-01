// The self-hosted service: @cordis-accounts/app + @cordis-accounts/auth + @cordis-accounts/domain over
// one Kysely database (Postgres, PGlite or node:sqlite), snapshot blobs in the database or on disk,
// Brave-style deletion webhooks, and session list/revoke.
//
// Better Auth owns sign-in, provider links and sessions. The domain mirrors them with the SAME ids:
// the Better Auth user id (acct_…) is the domain account id, the Better Auth account row id
// (link_…) is the domain link id, the Better Auth session id is the domain session id. The mirror is
// kept by Better Auth database hooks that run after commit.
import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { webHandler } from '@cordis-accounts/web';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { sql, type Kysely } from 'kysely';
import { createApp, type ResolvedSession, type SessionResolver } from '@cordis-accounts/app';
import { createAuthOptions, isAdmittedProvider, OPEN_POLICY, signInOptions, type AuthProviders, type SignInPolicy } from '@cordis-accounts/auth';
import { AccountDomain, DomainError, isDomainError, opaqueId, accountSnapshotValidator, ServiceFeatures, type ServiceConfig, type WebhookOptions, type DomainEvent, type DomainEventType, type EventSink, type SessionRevoker } from '@cordis-accounts/domain';
import { openDatabase, type DatabaseConfig, type OpenDatabase } from './db.ts';
import { openBlobStore, type BlobConfig } from './blobs.ts';
import { migrateDomain, type Database } from './schema.ts';
import { KyselyAccountStore } from './store.ts';
import { KyselyWaitlistStore } from './waitlist.ts';

export const VARIANT = 'self-hosted';
export const VERSION = '0.1.0';

export interface SelfHostedConfig {
  database: DatabaseConfig;
  blobs: BlobConfig;
  /** Public origin of this service (the Better Auth baseURL). */
  baseURL: string;
  /** Better Auth secret, at least 32 characters. Generated per run in tests; never committed. */
  secret: string;
  providers: AuthProviders;
  /** Who may sign in and whether Google is live or on the waitlist (configFromEnv: parseSignInPolicy). Default OPEN_POLICY. */
  policy?: SignInPolicy;
  trustedOrigins?: string[];
  services?: ServiceConfig[];
  webhooks?: WebhookOptions;
  /** Optional local JSONL event sink; never receives provider subjects or credentials. */
  events?: EventSink;
  /** Explicit demo injection only. No environment variable enables unchecked snapshots. */
  testHooks?: boolean;
  sessionVersion?: number;
  minSessionVersion?: number;
  /** Background retry interval for webhooks; 0 disables the timer (tests call deliverDue()). Default 5000. */
  webhookRetryIntervalMs?: number;
}

const iso = (d: Date | string): string => (d instanceof Date ? d : new Date(d)).toISOString();
const tokenHash = (token: string): string => createHash('sha256').update(token.split('.')[0]).digest('hex');
const BEARER = /^Bearer\s+(\S+)$/i;

/** Deletes the Better Auth session row and remembers its token hash so a revoked device hears `device_revoked`. */
class BetterAuthSessionRevoker implements SessionRevoker {
  readonly #db: Kysely<any>;
  constructor(db: Kysely<any>) {
    this.#db = db;
  }
  async revoke(sessionId: string): Promise<void> {
    const row = (await this.#db.selectFrom('session').select('token').where('id', '=', sessionId).executeTakeFirst()) as { token: string } | undefined;
    if (row?.token) {
      await this.#db
        .insertInto('ca_revoked_token')
        .values({ token_hash: tokenHash(row.token), session_id: sessionId, revoked_at: new Date().toISOString() })
        .onConflict((oc: any) => oc.column('token_hash').doNothing())
        .execute();
    }
    await this.#db.deleteFrom('session').where('id', '=', sessionId).execute();
  }
}

/** Fans one domain event out to several sinks (webhooks today). */
class Sinks implements EventSink {
  readonly sinks: EventSink[];
  constructor(sinks: EventSink[]) {
    this.sinks = sinks;
  }
  async emit(e: DomainEvent): Promise<void> {
    for (const s of this.sinks) await s.emit(e);
  }
}

export async function createSelfHostedService(cfg: SelfHostedConfig) {
  const opened: OpenDatabase = await openDatabase(cfg.database);
  const { db, family } = opened;
  await migrateDomain(db, family);

  const store = new KyselyAccountStore(db);
  const blobs = openBlobStore(cfg.blobs, db);
  const sink = new Sinks(cfg.events ? [cfg.events] : []);
  const revoker = new BetterAuthSessionRevoker(db as Kysely<any>);
  const domain = new AccountDomain({
    store, blobs, events: sink, sessionRevoker: revoker, validator: accountSnapshotValidator,
    sessionVersion: cfg.sessionVersion, minSessionVersion: cfg.minSessionVersion,
    authLinkRemover: {
      async remove(link) {
        await db.transaction().execute(async (tx) => {
          await tx.updateTable('ca_account').set({ display_name: sql`display_name` }).where('id', '=', link.accountId).execute();
          const mine = await tx.selectFrom('ca_link').select('id').where('account_id', '=', link.accountId).execute();
          if (!mine.some((l) => l.id === link.id)) throw new DomainError('not_found');
          if (mine.length <= 1) throw new DomainError('last_link');
          await (tx as Kysely<any>).deleteFrom('account').where('userId', '=', link.accountId)
            .where('providerId', '=', link.provider).where('accountId', '=', link.subject).execute();
          await tx.deleteFrom('ca_link').where('id', '=', link.id).execute();
        });
      },
    },
  });
  const services = await ServiceFeatures.create({ domain, services: cfg.services ?? [], issuer: new URL(cfg.baseURL).origin,
    ...(cfg.webhooks ? { webhooks: cfg.webhooks } : {}) });

  async function emit(type: DomainEventType, accountId: string, data: DomainEvent['data']) {
    const e: DomainEvent = { id: opaqueId('evt'), type, accountId, at: new Date().toISOString(), data };
    await store.appendEvent(e);
    await sink.emit(e);
  }

  const policy = cfg.policy ?? OPEN_POLICY;
  const options = createAuthOptions({
    database: { db: db as Kysely<any>, type: family },
    baseURL: cfg.baseURL,
    secret: cfg.secret,
    providers: cfg.providers,
    policy,
    ...(cfg.trustedOrigins ? { trustedOrigins: cfg.trustedOrigins } : {}),
    hooks: {
      // Deletion cascade through the domain: devices, sessions (revoked), snapshots + blobs, links,
      // then account.deleted -> per-service webhooks. Better Auth deletes its own rows afterwards.
      beforeDelete: async (user) => {
        if (await store.getAccount(user.id)) await domain.deleteAccount(user.id);
      },
      databaseHooks: {
        user: {
          create: {
            after: async (user) => {
              if (await store.getAccount(user.id)) return;
              await store.createAccount({
                id: user.id,
                createdAt: iso(user.createdAt),
                displayName: (user.name || 'Agency user').slice(0, 80),
                ...(user.image ? { avatarUrl: user.image } : {}),
              });
            },
          },
        },
        account: {
          create: {
            after: async (acc) => {
              if (!isAdmittedProvider(acc.providerId)) return;
              const now = iso(acc.createdAt ?? new Date());
              const inserted = await store.insertLink({ id: acc.id, accountId: acc.userId, provider: acc.providerId, subject: acc.accountId, linkedAt: now, lastSeenAt: now });
              if (!inserted) return;
              const links = await store.listLinks(acc.userId);
              await emit(links.length === 1 ? 'account.created' : 'account.linked', acc.userId, { provider: acc.providerId, linkId: acc.id });
            },
          },
          delete: {
            after: async (acc) => {
              const link = (await store.listLinks(acc.userId)).find((l) => l.id === acc.id);
              if (!link) return; // account deletion already removed it
              await store.deleteLink(acc.id);
              await emit('account.unlinked', acc.userId, { provider: link.provider, linkId: acc.id });
            },
          },
        },
        session: {
          create: {
            after: async (session, ctx) => {
              // Sessions minted by RFC 8628 /device/token are the device credential.
              if (!ctx?.path?.endsWith('/device/token')) return;
              await store.putSession({
                id: session.id,
                accountId: session.userId,
                kind: 'device',
                createdAt: iso(session.createdAt),
                expiresAt: iso(session.expiresAt),
                ...(session.userAgent ? { userAgent: session.userAgent } : {}),
              });
            },
          },
          delete: {
            after: async (session) => {
              // Better Auth's sign-out and revoke-session routes also have to update the
              // domain projection. Domain-initiated revocation already marked it first.
              const rec = await store.getSession(session.id);
              if (rec && !rec.revokedAt) await domain.revokeSession(rec.accountId, rec.id);
            },
          },
        },
      },
    },
  });

  const { runMigrations } = await getMigrations(options);
  await runMigrations();
  const auth = betterAuth(options);

  const sessions: SessionResolver = {
    async resolve(request: Request): Promise<ResolvedSession | null> {
      const bearer = BEARER.exec(request.headers.get('authorization') ?? '')?.[1];
      const via = bearer ? 'bearer' : 'cookie';
      // Better Auth can ignore an invalid signed bearer and fall back to the cookie. Once a
      // bearer is selected, never let that fallback make a browser session CSRF-exempt.
      const headers = new Headers(request.headers);
      if (bearer) headers.delete('cookie');
      const got = await auth.api.getSession({ headers }).catch(() => null);
      if (got) {
        const rec = await store.getSession(got.session.id);
        return {
          sessionId: got.session.id,
          accountId: got.user.id,
          kind: rec?.kind ?? 'browser',
          createdAt: iso(got.session.createdAt),
          expiresAt: iso(got.session.expiresAt),
          ...(got.session.userAgent ? { userAgent: got.session.userAgent } : {}),
          via,
        };
      }
      if (!bearer) return null;
      // A token whose session the domain revoked: resolve it so the app answers device_revoked.
      const hit = await db.selectFrom('ca_revoked_token').select('session_id').where('token_hash', '=', tokenHash(bearer)).executeTakeFirst();
      const rec = hit ? await store.getSession(hit.session_id) : null;
      if (!rec) return null;
      return { sessionId: rec.id, accountId: rec.accountId, kind: rec.kind, createdAt: rec.createdAt, expiresAt: rec.expiresAt, via };
    },
  };

  const origin = new URL(cfg.baseURL).origin;
  const trusted = [origin, ...(cfg.trustedOrigins ?? [])];
  const v1 = createApp({ domain, sessions, services, testHooks: cfg.testHooks, trustedOrigins: trusted, mode: cfg.providers.mode, version: VERSION,
    signIn: signInOptions(policy), waitlist: new KyselyWaitlistStore(db as Kysely<Database>) });
  const trustedSet = new Set(trusted.map((o) => new URL(o).origin));

  /** sess + csrf for the routes this variant adds (same rules as the app's own middleware). */
  async function caller(c: Context): Promise<ResolvedSession> {
    const s = await sessions.resolve(c.req.raw);
    if (!s) throw new DomainError('unauthorized');
    await domain.observeSession(s);
    if (c.req.method !== 'GET' && s.via !== 'bearer') {
      const o = c.req.header('origin');
      if (!o || !trustedSet.has(o)) throw new DomainError('csrf');
    }
    return s;
  }

  const app = new Hono();
  app.use('*', async (c, next) => {
    const page = await webHandler(c.req.raw);
    if (page) return page;
    await next();
  });
  app.onError((err, c) => {
    if (isDomainError(err)) return c.json(err.toJSON(), err.status as 400);
    return c.json({ error: 'internal' }, 500);
  });
  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.post('/api/auth/unlink-account', (c) => v1.fetch(c.req.raw));
  app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw));

  // Account deletion from /v1 must also remove the Better Auth user, its links and sessions.
  app.delete('/v1/me', async (c) => {
    const s = await caller(c);
    const r = await domain.deleteAccount(s.accountId);
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteUser(s.accountId);
    c.header('cache-control', 'no-store');
    return c.json({ ok: true, ...r });
  });

  app.get('/v1/variant', (c) => c.json({ variant: VARIANT, database: opened.kind, blobs: cfg.blobs.kind, webhookServices: services.listServices().filter((s) => s.deletionWebhook).map((s) => s.name) }));
  app.route('/', v1);

  let retry: Promise<unknown> | undefined;
  const interval = cfg.webhookRetryIntervalMs ?? 5_000;
  const timer = interval > 0 ? setInterval(() => {
    if (retry) return;
    retry = services.deliverDue().catch((error) => console.error('deletion webhook delivery failed', error))
      .finally(() => { retry = undefined; });
  }, interval) : undefined;
  timer?.unref();

  return {
    app,
    auth,
    domain,
    store,
    blobs,
    services,
    db: opened,
    async close() {
      if (timer) clearInterval(timer);
      await retry;
      await opened.close();
    },
  };
}

export type SelfHostedService = Awaited<ReturnType<typeof createSelfHostedService>>;
export type { Database };
