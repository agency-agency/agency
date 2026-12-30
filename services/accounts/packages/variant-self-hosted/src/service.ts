// The self-hosted service: @cordis-accounts/app + @cordis-accounts/auth + @cordis-accounts/domain over
// one Kysely database (node:sqlite), and session list/revoke.
//
// Better Auth owns sign-in, provider links and sessions. The domain mirrors them with the SAME ids:
// the Better Auth user id (acct_…) is the domain account id, the Better Auth account row id
// (link_…) is the domain link id, the Better Auth session id is the domain session id. The mirror is
// kept by Better Auth database hooks that run after commit.
import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import type { HttpBindings } from '@hono/node-server';
import { webHandler } from '@cordis-accounts/web';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { sql, type Kysely } from 'kysely';
import {
  NO_RATE_LIMIT,
  createApp,
  createAuthRoutes,
  recordTakeoverOffer,
  type ClientInfo,
  type RateLimiter,
  type ResolvedSession,
  type SessionResolver,
  type Verifications,
} from '@cordis-accounts/app';
import { PendingIdentities, SESSION_EXPIRES_IN, createAuthOptions, isAdmittedProvider, type AuthProviders } from '@cordis-accounts/auth';
import { AccountDomain, DomainError, SYNC_TABLES, SqlSyncStore, isDomainError, opaqueId, type DomainEvent, type DomainEventType, type EventSink, type SessionRevoker } from '@cordis-accounts/domain';
import { openDatabase, type DatabaseConfig, type OpenDatabase } from './db.ts';
import { migrateDomain, type Database } from './schema.ts';
import { KyselyAccountStore, kyselySyncRunner } from './store.ts';

export const VARIANT = 'self-hosted';
export const VERSION = '0.1.0';

export interface SelfHostedConfig {
  database: DatabaseConfig;
  /** Public origin of this service (the Better Auth baseURL). */
  baseURL: string;
  /** Better Auth secret, at least 32 characters. Generated per run in tests; never committed. */
  secret: string;
  providers: AuthProviders;
  trustedOrigins?: string[];
  /** Optional local JSONL event sink; never receives provider subjects or credentials. */
  events?: EventSink;
  /**
   * Limits device-code requests, user-code lookups and sign-in starts per client address. None by default: behind a
   * proxy every request has the proxy's address. A MemoryRateLimiter from @cordis-accounts/app is the in-memory one.
   */
  rateLimiter?: RateLimiter;
}

/** The socket's address (the node server's); a request handed to `app.fetch` without one has none. */
export function socketClient(c: Context): ClientInfo {
  const ip = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket?.remoteAddress ?? null;
  return { ip, location: null };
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

/** Fans one domain event out to several sinks. */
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
  const { db } = opened;
  await migrateDomain(db);

  const store = new KyselyAccountStore(db);
  const sink = new Sinks(cfg.events ? [cfg.events] : []);
  const revoker = new BetterAuthSessionRevoker(db as Kysely<any>);
  const authDb = db as Kysely<any>;
  // Identities a provider callback proved before their first link (see onProfile below).
  const pending = new PendingIdentities();

  const domain = new AccountDomain({
    store, events: sink, sessionRevoker: revoker,
    sync: new SqlSyncStore(kyselySyncRunner(db), { accountTable: 'ca_account' }),
    authAccounts: {
      // The Better Auth user (same id), its provider rows, sessions and device codes, the records kept for its device
      // codes and its takeover offer, and the revoked-token rows of its sessions.
      async remove(accountId, owned) {
        await db.transaction().execute(async (tx) => {
          const t = tx as Kysely<any>;
          const codes = (await t.selectFrom('deviceCode').select('userCode').where('userId', '=', accountId).execute()) as Array<{ userCode: string }>;
          const records = [`takeover:${accountId}`, ...codes.map((c) => `device-request:${c.userCode}`)];
          await t.deleteFrom('verification').where('identifier', 'in', records).execute();
          // The record tying each of its device codes (kept hashed) to its user code.
          if (codes.length) await t.deleteFrom('verification').where('identifier', 'like', 'device-code:%').where('value', 'in', codes.map((c) => c.userCode)).execute();
          if (owned.sessions.length) await t.deleteFrom('ca_revoked_token').where('session_id', 'in', owned.sessions).execute();
          await t.deleteFrom('deviceCode').where('userId', '=', accountId).execute();
          await t.deleteFrom('session').where('userId', '=', accountId).execute();
          await t.deleteFrom('account').where('userId', '=', accountId).execute();
          await t.deleteFrom('user').where('id', '=', accountId).execute();
        });
      },
      // A sign-in taken over from an emptied account: a new provider row on this user, which the account.create
      // hook below links in the domain with the identity held here.
      async add(accountId, identity) {
        pending.hold(identity);
        const ctx = await auth.$context;
        await ctx.internalAdapter.createAccount({ userId: accountId, providerId: identity.provider, accountId: identity.subject });
      },
    },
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

  async function emit(type: DomainEventType, accountId: string, data: DomainEvent['data']) {
    const e: DomainEvent = { id: opaqueId('evt'), type, accountId, at: new Date().toISOString(), data };
    await store.appendEvent(e);
    await sink.emit(e);
  }

  /** Better Auth's verification rows, for the records the service keeps briefly. */
  const verifications: Verifications = {
    put: async (identifier, value, expiresAt) => {
      await (await auth.$context).internalAdapter.createVerificationValue({ identifier, value, expiresAt });
    },
    find: async (identifier) => {
      const v = await (await auth.$context).internalAdapter.findVerificationValue(identifier);
      return v && new Date(v.expiresAt).getTime() > Date.now() ? { value: v.value, expiresAt: new Date(v.expiresAt) } : null;
    },
    consume: async (identifier) => {
      const v = await (await auth.$context).internalAdapter.consumeVerificationValue(identifier);
      return v ? { value: v.value, expiresAt: new Date(v.expiresAt) } : null;
    },
    remove: async (identifier) => {
      await (await auth.$context).internalAdapter.deleteVerificationByIdentifier(identifier);
    },
  };

  const options = createAuthOptions({
    database: { db: db as Kysely<any>, type: 'sqlite' },
    baseURL: cfg.baseURL,
    secret: cfg.secret,
    providers: cfg.providers,
    ...(cfg.trustedOrigins ? { trustedOrigins: cfg.trustedOrigins } : {}),
    hooks: {
      // A link that proved a sign-in another account holds: offer to take that account over.
      onLink: async (userId, identity) => {
        const held = await store.findLink(identity.provider, identity.subject);
        if (held && held.accountId !== userId && (await store.getAccount(userId))) await recordTakeoverOffer(verifications, userId, identity);
      },
      // Each sign-in refreshes a linked identity's login, name and avatar; a new one waits for its link.
      onProfile: async (identity) => {
        if (!(await domain.refreshIdentity(identity))) pending.hold(identity);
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
              const proved = pending.take(acc.providerId, acc.accountId);
              const inserted = await store.insertLink({
                id: acc.id,
                accountId: acc.userId,
                provider: acc.providerId,
                subject: acc.accountId,
                ...(proved?.providerLogin ? { providerLogin: proved.providerLogin } : {}),
                ...(proved ? { displayName: (proved.displayName || 'Agency user').slice(0, 80) } : {}),
                ...(proved?.avatarUrl ? { avatarUrl: proved.avatarUrl } : {}),
                linkedAt: now,
                lastSeenAt: now,
              });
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
  const v1 = createApp({ domain, sessions, trustedOrigins: trusted, mode: cfg.providers.mode, version: VERSION, verifications });
  const authRoutes = createAuthRoutes({
    handler: (r) => auth.handler(r),
    sessions,
    verifications,
    limiter: cfg.rateLimiter ?? NO_RATE_LIMIT,
    client: socketClient,
    v1,
  });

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

  // Better Auth behind the shared auth routes; `POST /api/auth/unlink-account` is answered by the /v1 app there.
  app.route('/', authRoutes);

  app.get('/v1/variant', (c) => c.json({ variant: VARIANT, database: 'sqlite' }));
  app.route('/', v1);

  /**
   * The daily clean-up: expired device codes and short-lived records, revoked-token rows older than a session could
   * have lived (past that, the token would have lapsed anyway), and agencies, skills and keys whose account is gone: a
   * service from before those tables, rolled back to for a while, deletes an account without them.
   */
  async function cleanup(now = new Date()): Promise<void> {
    const ctx = await auth.$context;
    for (const model of ['deviceCode', 'verification']) {
      await ctx.adapter.deleteMany({ model, where: [{ field: 'expiresAt', operator: 'lt', value: now }] });
    }
    const cutoff = new Date(now.getTime() - SESSION_EXPIRES_IN * 1000).toISOString();
    await db.deleteFrom('ca_revoked_token').where('revoked_at', '<', cutoff).execute();
    for (const t of SYNC_TABLES) await sql`delete from ${sql.table(t)} where account_id not in (select id from ca_account)`.execute(db);
  }

  return {
    app,
    auth,
    domain,
    store,
    cleanup,
    db: opened,
    async close() {
      await opened.close();
    },
  };
}

export type SelfHostedService = Awaited<ReturnType<typeof createSelfHostedService>>;
export type { Database };
