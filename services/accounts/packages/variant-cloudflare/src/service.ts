// Composition for the cloudflare variant: Better Auth (D1 through the Kysely D1Dialect) +
// AccountDomain (D1AccountStore) + the shared Hono /v1 app, behind one Hono router.
//
//   /api/auth/*            Better Auth (OAuth callbacks, device authorization, bearer), behind the shared
//                          auth routes (bearer limits, rate limits on RATE_LIMIT, device-request details)
//   /api/auth/device/token gated first by the DevicePollLimiter Durable Object
//   /v1/*                  @cordis-accounts/app over the domain
//   cleanup()              the daily clean-up the Worker's cron runs
import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types';
import { Hono, type Context } from 'hono';
import { Kysely, sql } from 'kysely';
import { betterAuth } from 'better-auth';
import {
  authBodyLimit,
  createApp,
  createAuthRoutes,
  recordTakeoverOffer,
  type ClientInfo,
  type RateLimiter,
  type ResolvedSession,
  type SessionResolver,
  type Verifications,
} from '@cordis-accounts/app';
import { PendingIdentities, SESSION_EXPIRES_IN, createAuthOptions, type AuthProviders } from '@cordis-accounts/auth';
import { Provider } from '@cordis-accounts/contracts';
import { AccountDomain, DomainError, SYNC_TABLES, SqlSyncStore } from '@cordis-accounts/domain';
import { D1Dialect, runBatch } from './d1-dialect.ts';
import { D1AccountStore, d1SyncRunner } from './d1-store.ts';
import { deviceCodeOf, type DevicePollLimiter } from './poll-limiter.ts';

export interface Env {
  DB: D1Database;
  DEVICE_POLL: DurableObjectNamespace<DevicePollLimiter>;
  /** The Workers rate-limit binding (wrangler `[[ratelimits]]`), keyed on the client's address. */
  RATE_LIMIT: RateLimiter;
  /** Public origin of this Worker, e.g. http://127.0.0.1:8787 in `wrangler dev`. */
  CA_BASE_URL: string;
  /** Better Auth secret (>= 32 chars). The local mock launcher generates and persists it in .work/. */
  CA_AUTH_SECRET: string;
  /** 'mock' (default) or 'live'. */
  CA_MODE?: string;
  /** Canonical provider mode; CA_MODE remains a compatibility alias. */
  CA_PROVIDERS?: string;
  CA_VERSION?: string;
  /** Extra trusted origins, comma separated. */
  CA_TRUSTED_ORIGINS?: string;
  MOCK_GOOGLE_ISSUER?: string;
  MOCK_GITHUB_URL?: string;
  CA_GOOGLE_CLIENT_ID?: string;
  CA_GOOGLE_CLIENT_SECRET?: string;
  CA_GITHUB_CLIENT_ID?: string;
  CA_GITHUB_CLIENT_SECRET?: string;
  CA_GITHUB_APP_TYPE?: 'github-app' | 'oauth-app';
}

/** Better Auth's own tables, as far as the composition reads them. */
interface AuthTables {
  user: { id: string; name: string; image: string | null };
  account: { id: string; userId: string; providerId: string; accountId: string; createdAt: string };
  session: { id: string; userId: string; token: string };
  deviceCode: { id: string; userCode: string; userId: string | null };
  verification: { id: string; identifier: string; value: string };
  ca_revoked_tokens: { token_hash: string; session_id: string; revoked_at: string };
  ca_sessions: { id: string; account_id: string };
}

/** Rows one clean-up statement removes at most, and the statements the daily clean-up runs per table at most. */
export const CLEANUP_CHUNK = 5000;
export const CLEANUP_ROUNDS = 100;
/** Expired device codes, and expired records, that each device code issued removes at most. */
export const ISSUE_PRUNE = 10;

/** Deletes at most `limit` rows of `table` whose `column` (an ISO time) is before `before`, oldest rows first by rowid. */
function rowsBefore(table: 'deviceCode' | 'verification' | 'ca_revoked_tokens', column: string, before: string, limit: number) {
  return sql`DELETE FROM ${sql.table(table)} WHERE rowid IN (SELECT rowid FROM ${sql.table(table)} WHERE ${sql.ref(column)} < ${before} LIMIT ${limit})`;
}

/** Deletes at most `limit` rows of an agencies, skills or keys table whose account is gone. */
function orphansOf(table: (typeof SYNC_TABLES)[number], limit: number) {
  return sql`DELETE FROM ${sql.table(table)} WHERE rowid IN (SELECT t.rowid FROM ${sql.table(table)} t WHERE NOT EXISTS (SELECT 1 FROM ca_accounts a WHERE a.id = t.account_id) LIMIT ${limit})`;
}

/** Where the request came from: Cloudflare's client address header and its rough location of that address. */
export function cloudflareClient(c: Context): ClientInfo {
  const ip = c.req.header('cf-connecting-ip')?.trim() || null;
  const cf = (c.req.raw as { cf?: Record<string, unknown> }).cf;
  const pick = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined);
  const location = { city: pick(cf?.city), region: pick(cf?.region), country: pick(cf?.country) };
  const known = Object.fromEntries(Object.entries(location).filter(([, v]) => v !== undefined));
  return { ip: ip && ip.length <= 64 ? ip : null, location: Object.keys(known).length ? known : null };
}

/**
 * The sign-in providers a Worker uses, read from its bindings. Each entry point brings its own: the live one (worker.ts) the
 * live GitHub and Google only, the local one (dev-worker.ts) also the mock ones, so the live bundle holds no mock provider.
 */
export type ProvidersOf = (env: Env) => AuthProviders;

export function createService(env: Env, providers: AuthProviders) {
  const store = new D1AccountStore(env.DB);
  const authDb = new Kysely<AuthTables>({ dialect: new D1Dialect({ database: env.DB }) });

  const domain = new AccountDomain({
    store,
    sync: new SqlSyncStore(d1SyncRunner(env.DB), { accountTable: 'ca_accounts' }),
    authLinkRemover: {
      remove: async (link) => {
        // Every Worker composes its own domain. Enforce the final-provider invariant inside one
        // serialized D1 batch, so concurrent requests cannot each remove the other's final link.
        const [, removed] = await runBatch(env.DB, [
          sql`DELETE FROM account WHERE providerId=${link.provider} AND accountId=${link.subject}
            AND EXISTS (SELECT 1 FROM ca_links WHERE id=${link.id} AND account_id=${link.accountId})
            AND (SELECT COUNT(*) FROM ca_links WHERE account_id=${link.accountId}) > 1`.compile(authDb),
          sql`DELETE FROM ca_links WHERE id=${link.id} AND account_id=${link.accountId}
            AND (SELECT COUNT(*) FROM ca_links WHERE account_id=${link.accountId}) > 1`.compile(authDb),
        ]);
        if (removed.changes !== 1) throw new DomainError('last_link');
      },
    },
    sessionRevoker: {
      // Retain only the bearer hash before deleting its auth row, so a revoked device hears the
      // domain's precise error. The domain projection, not this lookup, decides whether it is live.
      revoke: async (sessionId) => {
        const row = await authDb.selectFrom('session').select('token').where('id', '=', sessionId).executeTakeFirst();
        if (row) await authDb.insertInto('ca_revoked_tokens').values({ token_hash: await tokenHash(row.token), session_id: sessionId, revoked_at: new Date().toISOString() }).onConflict((oc) => oc.column('token_hash').doNothing()).execute();
        await authDb.deleteFrom('session').where('id', '=', sessionId).execute();
      },
    },
    authAccounts: {
      // The Better Auth user behind the account, its provider rows, sessions and device codes, the records kept for
      // its device codes and its takeover offer, and the revoked-token rows of its sessions: one batch, so all or none.
      // For a deletion the domain's rows are still there (they go after this), so the sessions and codes are named by
      // subqueries: a list of them as bound values would pass D1's 100 bound parameters per statement on a long-used
      // account.
      remove: async (accountId, owned) => {
        const users = new Set<string>();
        for (const l of owned.links) {
          const row = await authDb.selectFrom('account').select('userId').where('providerId', '=', l.provider).where('accountId', '=', l.subject).executeTakeFirst();
          if (row) users.add(row.userId);
        }
        const ids = [...users]; // one per provider at most
        const codesOf = authDb.selectFrom('deviceCode').select(sql<string>`'device-request:' || "userCode"`.as('identifier')).where('userId', 'in', ids);
        await runBatch(env.DB, [
          authDb.deleteFrom('verification').where((eb) => eb.or([eb('identifier', '=', `takeover:${accountId}`), ...(ids.length ? [eb('identifier', 'in', codesOf)] : [])])).compile(),
          // The record tying each of its device codes (kept hashed) to its user code.
          ...(ids.length ? [authDb.deleteFrom('verification').where('identifier', 'like', 'device-code:%').where('value', 'in', authDb.selectFrom('deviceCode').select('userCode').where('userId', 'in', ids)).compile()] : []),
          authDb.deleteFrom('ca_revoked_tokens').where('session_id', 'in', authDb.selectFrom('ca_sessions').select('id').where('account_id', '=', accountId)).compile(),
          // A takeover removes these after the store's rows went, so there the sessions are named, a statement per 90.
          ...piecesOf(owned.sessions, 90).map((piece) => authDb.deleteFrom('ca_revoked_tokens').where('session_id', 'in', piece).compile()),
          ...(ids.length
            ? [
                authDb.deleteFrom('deviceCode').where('userId', 'in', ids).compile(),
                authDb.deleteFrom('session').where('userId', 'in', ids).compile(),
                authDb.deleteFrom('account').where('userId', 'in', ids).compile(),
                authDb.deleteFrom('user').where('id', 'in', ids).compile(),
              ]
            : []),
        ]);
      },
      // A sign-in taken over from an emptied account: a new provider row on this account's user, which the
      // account.create hook below links in the domain with the identity held here.
      add: async (accountId, identity) => {
        const userId = await userIdForAccount(accountId);
        if (!userId) throw new DomainError('not_found');
        pending.hold(identity);
        const ctx = await auth.$context;
        await ctx.internalAdapter.createAccount({ userId, providerId: identity.provider, accountId: identity.subject });
      },
    },
  });

  /** The Better Auth user behind a domain account: the owner of its links' provider rows. */
  async function userIdForAccount(accountId: string): Promise<string | null> {
    for (const l of await store.listLinks(accountId)) {
      const row = await authDb.selectFrom('account').select('userId').where('providerId', '=', l.provider).where('accountId', '=', l.subject).executeTakeFirst();
      if (row) return row.userId;
    }
    return null;
  }

  /** The domain account behind a Better Auth user: found through the user's (provider, subject) links. */
  async function accountIdForUser(userId: string): Promise<string | null> {
    const rows = await authDb.selectFrom('account').select(['providerId', 'accountId']).where('userId', '=', userId).orderBy('createdAt').execute();
    for (const r of rows) {
      if (!isProvider(r.providerId)) continue;
      const link = await store.findLink(r.providerId, r.accountId);
      if (link) return link.accountId;
    }
    return null;
  }

  // Identities this request's provider callback proved before their first link (see onProfile below).
  const pending = new PendingIdentities();

  /** A new Better Auth provider link becomes a domain sign-in (first link) or a domain link (later ones). */
  async function onProviderLinked(row: { userId: string; providerId: string; accountId: string }): Promise<void> {
    if (!isProvider(row.providerId)) return; // validateUserInfo already refuses other providers
    const provider: Provider = row.providerId;
    const proved = pending.take(provider, row.accountId);
    const user = proved ? undefined : await authDb.selectFrom('user').select(['name', 'image']).where('id', '=', row.userId).executeTakeFirst();
    const identity = proved ?? {
      provider,
      subject: row.accountId,
      displayName: user?.name || 'Agency user',
      ...(user?.image ? { avatarUrl: user.image } : {}),
    };
    const existing = await accountIdForUser(row.userId);
    if (existing) await domain.linkProvider(existing, identity);
    else await domain.signIn(identity);
  }

  const trustedOrigins = [new URL(env.CA_BASE_URL).origin, ...(env.CA_TRUSTED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)];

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
    database: { dialect: new D1Dialect({ database: env.DB }), type: 'sqlite', transaction: false },
    baseURL: env.CA_BASE_URL,
    secret: env.CA_AUTH_SECRET,
    providers,
    trustedOrigins,
    ipAddressHeaders: ['cf-connecting-ip'],
    hooks: {
      // A link that proved a sign-in another account holds: offer to take that account over.
      onLink: async (userId, identity) => {
        const accountId = await accountIdForUser(userId);
        const held = await store.findLink(identity.provider, identity.subject);
        if (accountId && held && held.accountId !== accountId) await recordTakeoverOffer(verifications, accountId, identity);
      },
      // Each sign-in refreshes a linked identity's login, name and avatar; a new one waits for its link.
      onProfile: async (identity) => {
        if (!(await domain.refreshIdentity(identity))) pending.hold(identity);
      },
      databaseHooks: {
        account: {
          create: { after: async (account) => onProviderLinked(account) },
          delete: { after: async (account) => {
            if (!isProvider(account.providerId)) return;
            const link = await store.findLink(account.providerId, account.accountId);
            if (link) await domain.unlinkProvider(link.accountId, link.id);
          } },
        },
        session: {
          delete: { after: async (session) => {
            const rec = await store.getSession(session.id);
            if (!rec || rec.revokedAt) return;
            await authDb.insertInto('ca_revoked_tokens').values({ token_hash: await tokenHash(session.token), session_id: session.id, revoked_at: new Date().toISOString() }).onConflict((oc) => oc.column('token_hash').doNothing()).execute();
            await domain.revokeSession(rec.accountId, rec.id);
          } },
          create: {
            // Record the session kind at birth: a session minted by the device-token grant is a device session.
            after: async (session, ctx) => {
              const accountId = await accountIdForUser(session.userId);
              if (!accountId) return;
              const kind = ctx?.path === '/device/token' ? 'device' : 'browser';
              await store.putSession({
                id: session.id,
                accountId,
                kind,
                createdAt: new Date(session.createdAt).toISOString(),
                expiresAt: new Date(session.expiresAt).toISOString(),
                ...(session.userAgent ? { userAgent: session.userAgent } : {}),
              });
            },
          },
        },
      },
    },
  });
  // Better Auth reads the table layout (sqlite_master, then each table's columns) once per auth instance before its
  // first query, and the Worker builds one per request: seven D1 queries on every request. The layout is the one
  // migration's, which a test compares with what these options need.
  const auth = betterAuth({ ...options, advanced: { ...options.advanced, database: { ...options.advanced.database, validateSchema: false } } });

  const sessions: SessionResolver = {
    async resolve(request: Request): Promise<ResolvedSession | null> {
      const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
      // Better Auth ignores invalid signed bearers rather than invalidating an existing cookie.
      // Resolve bearer requests without cookies so a browser session never bypasses our CSRF check.
      const headers = new Headers(request.headers);
      if (bearer) headers.delete('cookie');
      const r = await auth.api.getSession({ headers });
      if (!r) {
        if (!bearer) return null;
        const hit = await authDb.selectFrom('ca_revoked_tokens').select('session_id').where('token_hash', '=', await tokenHash(bearer)).executeTakeFirst();
        if (!hit) return null;
        const rec = await store.getSession(hit.session_id);
        if (!rec) return null; // deleted accounts are unauthorized, never reconstituted
        return { sessionId: rec.id, accountId: rec.accountId, kind: rec.kind, createdAt: rec.createdAt, expiresAt: rec.expiresAt, via: 'bearer' };
      }
      const rec = await store.getSession(r.session.id);
      const accountId = rec?.accountId ?? (await accountIdForUser(r.user.id));
      if (!accountId) return null;
      return {
        sessionId: r.session.id,
        accountId,
        kind: rec?.kind ?? 'browser',
        createdAt: new Date(r.session.createdAt).toISOString(),
        expiresAt: new Date(r.session.expiresAt).toISOString(),
        ...(r.session.userAgent ? { userAgent: r.session.userAgent } : {}),
        via: bearer ? 'bearer' : 'cookie',
      };
    },
  };

  const v1 = createApp({ domain, sessions, trustedOrigins, mode: providers.mode, version: env.CA_VERSION ?? '0.1.0', verifications });
  const authRoutes = createAuthRoutes({ handler: (r) => auth.handler(r), sessions, verifications, limiter: env.RATE_LIMIT, client: cloudflareClient, v1 });

  const router = new Hono();
  // Settle Better Auth's async init (plugin init, OIDC discovery, lazy imports) inside this request's
  // I/O context. A request that returned before init settled would leave module-level work owned by a
  // finished context, and workerd then hangs the next request that awaits it.
  router.use('*', async (_c, next) => {
    await auth.$context;
    await next();
  });
  // The body limit of the auth routes goes first here: this reads the body ahead of them.
  router.post('/api/auth/device/token', authBodyLimit, async (c, next) => {
    const code = await deviceCodeOf(c.req.raw);
    if (code) {
      // When the limiter cannot be reached the poll goes on to Better Auth, which refuses an early poll itself:
      // an unreachable Durable Object must not stop every device sign-in.
      const d = await env.DEVICE_POLL.get(env.DEVICE_POLL.idFromName(await sha256(code)))
        .poll()
        .catch((e: unknown) => {
          console.error('device poll limiter unreachable:', String(e));
          return null;
        });
      if (d && !d.allowed) {
        return c.json({ error: 'slow_down', error_description: `poll at most every ${d.interval}s`, interval: d.interval }, 400, { 'cache-control': 'no-store' });
      }
    }
    return next();
  });
  // Each device code issued also removes up to ISSUE_PRUNE expired codes and as many expired records: more than one
  // issue adds, so expired rows go about as fast as they come and the tables hold little more than the codes still
  // live, rather than a day of them until the clean-up.
  router.post('/api/auth/device/code', async (c, next) => {
    await next();
    if (c.res.status !== 200) return;
    const before = new Date().toISOString();
    await runBatch(env.DB, [rowsBefore('deviceCode', 'expiresAt', before, ISSUE_PRUNE).compile(authDb), rowsBefore('verification', 'expiresAt', before, ISSUE_PRUNE).compile(authDb)]).catch((e: unknown) =>
      console.error('pruning expired device codes failed:', String(e)),
    );
  });
  // Better Auth behind the shared auth routes; `POST /api/auth/unlink-account` is answered by the /v1 app there.
  router.route('/', authRoutes);
  router.all('*', async (c) => v1.fetch(c.req.raw));

  /**
   * The daily clean-up: expired device codes and short-lived records, revoked-token rows older than a session could
   * have lived (past that, the token would have lapsed anyway), and agencies, skills and keys whose account is gone: a
   * Worker from before those tables, rolled back to for a while, deletes an account without them. Each table is cleaned in
   * statements of at most CLEANUP_CHUNK rows, at most CLEANUP_ROUNDS of them, so no statement nears D1's 30 seconds and a run stays under its
   * queries per invocation. A table that fails does not stop the others; the run then fails, naming it.
   */
  async function cleanup(now = new Date()): Promise<void> {
    const cutoff = new Date(now.getTime() - SESSION_EXPIRES_IN * 1000).toISOString();
    const steps = [
      ['deviceCode', rowsBefore('deviceCode', 'expiresAt', now.toISOString(), CLEANUP_CHUNK)],
      ['verification', rowsBefore('verification', 'expiresAt', now.toISOString(), CLEANUP_CHUNK)],
      ['ca_revoked_tokens', rowsBefore('ca_revoked_tokens', 'revoked_at', cutoff, CLEANUP_CHUNK)],
      ...SYNC_TABLES.map((table) => [table, orphansOf(table, CLEANUP_CHUNK)] as const),
    ] as const;
    const failed: string[] = [];
    for (const [table, statement] of steps) {
      try {
        for (let round = 0; round < CLEANUP_ROUNDS; round++) {
          const r = await statement.execute(authDb);
          if (Number(r.numAffectedRows ?? 0) < CLEANUP_CHUNK) break;
        }
      } catch (e) {
        console.error(`clean-up of ${table} failed:`, String(e));
        failed.push(table);
      }
    }
    if (failed.length) throw new Error(`clean-up failed for ${failed.join(', ')}`);
  }

  return { router, auth, domain, store, authDb, options, accountIdForUser, cleanup };
}

export type Service = ReturnType<typeof createService>;

/** `values` in consecutive pieces of at most `size`. */
function piecesOf<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function tokenHash(token: string): Promise<string> {
  // Better Auth bearer may include a cookie signature suffix; the stored token is the first part.
  return sha256(token.split('.')[0]);
}

function isProvider(v: string): v is Provider {
  return Provider.safeParse(v).success;
}
