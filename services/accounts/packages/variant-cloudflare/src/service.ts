// Composition for the cloudflare variant: Better Auth (D1 through the Kysely D1Dialect) +
// AccountDomain (D1AccountStore) + the shared Hono /v1 app, behind one Hono router.
//
//   /api/auth/*            Better Auth (OAuth callbacks, device authorization, bearer)
//   /api/auth/device/token gated first by the DevicePollLimiter Durable Object
//   /v1/*                  @cordis-accounts/app over the domain
import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import { Kysely, sql } from 'kysely';
import { betterAuth } from 'better-auth';
import { createApp, type ResolvedSession, type SessionResolver } from '@cordis-accounts/app';
import { PendingIdentities, createAuthOptions, liveProviders, mockProviders, type AuthProviders } from '@cordis-accounts/auth';
import { Provider } from '@cordis-accounts/contracts';
import { AccountDomain, DomainError } from '@cordis-accounts/domain';
import { D1Dialect, runBatch } from './d1-dialect.ts';
import { D1AccountStore } from './d1-store.ts';
import { deviceCodeOf, type DevicePollLimiter } from './poll-limiter.ts';

export interface Env {
  DB: D1Database;
  DEVICE_POLL: DurableObjectNamespace<DevicePollLimiter>;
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
  ca_revoked_tokens: { token_hash: string; session_id: string; revoked_at: string };
}

function providersFor(env: Env): AuthProviders {
  const mode = env.CA_PROVIDERS ?? env.CA_MODE ?? 'mock';
  if (mode === 'live') return liveProviders(env as unknown as Record<string, unknown>);
  if (mode !== 'mock') throw new Error('CA_PROVIDERS must be mock or live');
  if (!env.MOCK_GOOGLE_ISSUER || !env.MOCK_GITHUB_URL) throw new Error('mock mode needs MOCK_GOOGLE_ISSUER and MOCK_GITHUB_URL');
  return mockProviders({ googleIssuer: env.MOCK_GOOGLE_ISSUER, githubUrl: env.MOCK_GITHUB_URL });
}

export function createService(env: Env) {
  const store = new D1AccountStore(env.DB);
  const authDb = new Kysely<AuthTables>({ dialect: new D1Dialect({ database: env.DB }) });

  const domain = new AccountDomain({
    store,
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
  });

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

  const providers = providersFor(env);
  const trustedOrigins = [new URL(env.CA_BASE_URL).origin, ...(env.CA_TRUSTED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)];

  const options = createAuthOptions({
    database: { dialect: new D1Dialect({ database: env.DB }), type: 'sqlite', transaction: false },
    baseURL: env.CA_BASE_URL,
    secret: env.CA_AUTH_SECRET,
    providers,
    trustedOrigins,
    hooks: {
      beforeDelete: async (user) => {
        const accountId = await accountIdForUser(user.id);
        if (accountId) await domain.deleteAccount(accountId);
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
  const auth = betterAuth(options);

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

  const v1 = createApp({ domain, sessions, trustedOrigins, mode: providers.mode, version: env.CA_VERSION ?? '0.1.0' });

  const router = new Hono();
  // Settle Better Auth's async init (plugin init, OIDC discovery, lazy imports) inside this request's
  // I/O context. A request that returned before init settled would leave module-level work owned by a
  // finished context, and workerd then hangs the next request that awaits it.
  router.use('*', async (_c, next) => {
    await auth.$context;
    await next();
  });
  router.post('/api/auth/device/token', async (c, next) => {
    const code = await deviceCodeOf(c.req.raw);
    if (code) {
      const stub = env.DEVICE_POLL.get(env.DEVICE_POLL.idFromName(await sha256(code)));
      const d = await stub.poll();
      if (!d.allowed) {
        return c.json({ error: 'slow_down', error_description: `poll at most every ${d.interval}s`, interval: d.interval }, 400, { 'cache-control': 'no-store' });
      }
    }
    return next();
  });
  // Keep Better Auth's public unlink shape, but enforce authorization and the atomic final-link
  // rule through the shared app before its generic auth handler can delete the provider row.
  router.post('/api/auth/unlink-account', async (c) => v1.fetch(c.req.raw));
  router.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw));
  // DELETE /v1/me: the app runs the domain cascade (links, devices, sessions) with
  // its own authz; on success the Better Auth user goes too, so a later sign-in starts a new account.
  router.delete('/v1/me', async (c) => {
    const who = await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
    const res = await v1.fetch(c.req.raw);
    if (res.ok && who) await deleteAuthUser(who.user.id);
    return res;
  });
  router.all('*', async (c) => v1.fetch(c.req.raw));

  async function deleteAuthUser(userId: string): Promise<void> {
    await runBatch(env.DB, [
      authDb.deleteFrom('session').where('userId', '=', userId).compile(),
      authDb.deleteFrom('account').where('userId', '=', userId).compile(),
      authDb.deleteFrom('user').where('id', '=', userId).compile(),
    ]);
  }

  return { router, auth, domain, store, authDb, options, accountIdForUser };
}

export type Service = ReturnType<typeof createService>;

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
