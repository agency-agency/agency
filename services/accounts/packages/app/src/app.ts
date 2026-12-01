// createApp(deps): the /v1/* account API as a Hono app over the domain. Runtime-neutral: the same app
// object serves on @hono/node-server (`serve({ fetch: app.fetch })`) and on Workers (`export default app`).
// Authentication is injected (SessionResolver); Better Auth plugs in through it.
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { PLATFORM_CAPABILITIES, Platform, CONTRACTS_VERSION } from '@cordis-accounts/contracts';
import { DomainError, isDomainError, normaliseWaitlistEmail, type AccountDomain, type Principal, type ServiceFeatures, type WaitlistStore } from '@cordis-accounts/domain';

/** A session as resolved from a request, plus how its credential arrived. */
export interface ResolvedSession extends Principal {
  /** 'bearer' = Authorization: Bearer (devices); 'cookie' = browser cookie. */
  via: 'bearer' | 'cookie';
}

/**
 * Resolves the caller's session from the raw request. Returns null when there is no valid credential.
 * An adapter should still resolve a token whose session the domain revoked (returning its id) when it
 * can, so the app answers `device_revoked` rather than a bare `unauthorized`.
 */
export interface SessionResolver {
  resolve(request: Request): Promise<ResolvedSession | null>;
}

/** Public sign-in description (same shape as @cordis-accounts/auth `SignInOptions`). */
export interface SignInOptions {
  providers: Array<{ provider: 'github' | 'google'; state: 'enabled' | 'waitlist' }>;
  inviteOnly: boolean;
}

export interface AppDeps {
  domain: AccountDomain;
  sessions: SessionResolver;
  /** Origins allowed to send state-changing cookie requests (the service origin). */
  trustedOrigins: string[];
  mode?: 'mock' | 'live';
  version?: string;
  /** Request body cap for snapshot uploads. Default 12 MiB (base64 of the 8 MiB domain cap). */
  maxBodyBytes?: number;
  /** brave/accounts-style service features (tokens, deletion webhooks, key slots). Routes 404 without it. */
  services?: ServiceFeatures;
  /** Explicit fixture injection for the demo only; authenticated and subject to normal CSRF. */
  testHooks?: boolean;
  /**
   * Served at GET /v1/signin-options (public, no-store). When absent the route answers as if both
   * providers were enabled and the beta open, so older pages keep working.
   */
  signIn?: SignInOptions;
  /**
   * The Google waitlist. POST /v1/waitlist exists only when this is set AND signIn lists Google in
   * state 'waitlist'; otherwise it is 404 not_found.
   */
  waitlist?: WaitlistStore;
}

type Env = { Variables: { session: ResolvedSession } };

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function fail(code: ConstructorParameters<typeof DomainError>[0], detail?: Record<string, string | number | null>): never {
  throw new DomainError(code, detail);
}

async function jsonBody(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    fail('invalid_request', { reason: 'json' });
  }
}

export function createApp(deps: AppDeps): Hono<Env> {
  const { domain } = deps;
  const trusted = new Set(deps.trustedOrigins.map((o) => new URL(o).origin));
  const app = new Hono<Env>();

  /** sess: a valid, unrevoked session; csrf for state-changing cookie requests. */
  const sess: MiddlewareHandler<Env> = async (c, next) => {
    const s = await deps.sessions.resolve(c.req.raw);
    if (!s) fail('unauthorized');
    await domain.observeSession(s); // throws device_revoked / session_revoked / unauthorized
    if (STATE_CHANGING.has(c.req.method) && s.via !== 'bearer') {
      const origin = c.req.header('origin');
      if (!origin || !trusted.has(origin)) fail('csrf');
    }
    c.set('session', s);
    await next();
  };

  /** Bearer-only device routes. */
  const deviceBearer: MiddlewareHandler<Env> = async (c, next) => {
    const s = c.get('session');
    if (s.via !== 'bearer' || s.kind !== 'device') fail('device_session_required');
    await next();
  };

  app.use('/v1/*', async (c, next) => {
    await next();
    c.header('cache-control', 'no-store');
  });

  app.onError((err, c) => {
    if (isDomainError(err)) return c.json(err.toJSON(), err.status as 400);
    return c.json({ error: 'internal' }, 500);
  });
  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  // ---- pub
  app.get('/v1/health', (c) => c.json({ ok: true, mode: deps.mode ?? 'mock', version: deps.version ?? '0.1.0', contracts: CONTRACTS_VERSION }));
  app.get('/v1/capabilities/:platform', (c) => {
    const p = Platform.safeParse(c.req.param('platform'));
    if (!p.success) fail('not_found');
    return c.json({ platform: p.data, ...PLATFORM_CAPABILITIES[p.data] });
  });
  app.get('/v1/signin-options', (c) =>
    c.json(
      deps.signIn ?? {
        providers: [
          { provider: 'github', state: 'enabled' },
          { provider: 'google', state: 'enabled' },
        ],
        inviteOnly: false,
      },
    ),
  );

  // ---- waitlist (Google's "join the beta" list; no read route). Public and unauthenticated: the
  // Origin check stops cross-site browser posts only, not scripted ones; it is not a rate limit.
  if (deps.waitlist && deps.signIn?.providers.some((p) => p.provider === 'google' && p.state === 'waitlist')) {
    const waitlist = deps.waitlist;
    app.post(
      '/v1/waitlist',
      async (c, next) => {
        // Origin first, before any of the body is read.
        const origin = c.req.header('origin');
        if (!origin || !trusted.has(origin)) fail('csrf');
        await next();
      },
      bodyLimit({ maxSize: 2048, onError: () => fail('payload_too_large') }),
      async (c) => {
        const body = await jsonBody(c);
        if (body === null || typeof body !== 'object' || Array.isArray(body)) fail('invalid_request', { reason: 'body' });
        const email = normaliseWaitlistEmail((body as { email?: unknown }).email);
        if (email === null) fail('invalid_request', { reason: 'email' });
        await waitlist.add({ email, createdAt: new Date().toISOString() });
        return c.json({ ok: true }, 202);
      },
    );
  }

  // ---- account
  app.get('/v1/me', sess, async (c) => {
    const s = c.get('session');
    const reveal = c.req.query('reveal') === '1' && s.kind === 'browser';
    return c.json(await domain.getAccount(s.accountId, { reveal }));
  });
  app.get('/v1/me/links', sess, async (c) => c.json(await domain.listLinks(c.get('session').accountId)));
  app.post('/v1/me/links/:id/unlink', sess, async (c) => {
    await domain.unlinkProvider(c.get('session').accountId, c.req.param('id'));
    return c.json({ ok: true });
  });
  // Better Auth compatibility: keep direct callers inside the same last-provider and auth-row
  // deletion policy. Variants mount this explicit route before their Better Auth wildcard.
  app.post('/api/auth/unlink-account', sess, async (c) => {
    const body = await jsonBody(c) as { providerId?: unknown; accountId?: unknown };
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('invalid_request');
    if (body.accountId !== undefined && typeof body.accountId !== 'string') fail('invalid_request');
    if (body.providerId !== undefined && typeof body.providerId !== 'string') fail('invalid_request');
    if (body.providerId === undefined && typeof body.accountId !== 'string') fail('invalid_request');
    const links = await domain.listLinks(c.get('session').accountId);
    // Better Auth 1.7.17 names its account ROW id (our link_ id), without providerId.
    // Retain the early draft's explicit provider + subject selector for older callers.
    const link = body.providerId === undefined
      ? links.find((l) => l.id === body.accountId)
      : links.find((l) => l.provider === body.providerId && (body.accountId === undefined || l.subject === body.accountId));
    if (!link) fail('not_found');
    await domain.unlinkProvider(c.get('session').accountId, link.id);
    c.header('cache-control', 'no-store');
    return c.json({ status: true });
  });
  app.delete('/v1/me', sess, async (c) => c.json({ ok: true, ...(await domain.deleteAccount(c.get('session').accountId)) }));
  app.get('/v1/sessions', sess, async (c) => {
    const s = c.get('session');
    return c.json(await domain.listSessions(s.accountId, s.sessionId));
  });

  // ---- devices
  app.post('/v1/devices/register', sess, deviceBearer, async (c) => {
    const device = await domain.registerDevice(c.get('session'), await jsonBody(c));
    return c.json(device, 201);
  });
  app.get('/v1/devices', sess, async (c) => c.json(await domain.listDevices(c.get('session').accountId)));
  app.post('/v1/devices/:id/revoke', sess, async (c) => c.json(await domain.revokeDevice(c.get('session').accountId, c.req.param('id'))));
  app.post('/v1/devices/:id/heartbeat', sess, deviceBearer, async (c) => {
    const body = (await jsonBody(c)) as { lastSnapshotApplied?: unknown };
    if (body === null || typeof body !== 'object') fail('invalid_request', { reason: 'body' });
    const lsa = body.lastSnapshotApplied;
    if (lsa !== undefined && typeof lsa !== 'string') fail('invalid_request', { reason: 'lastSnapshotApplied' });
    return c.json(await domain.heartbeat(c.get('session'), c.req.param('id'), lsa === undefined ? {} : { lastSnapshotApplied: lsa }));
  });

  // ---- profile snapshots
  app.get('/v1/profile/snapshots', sess, async (c) => c.json(await domain.listSnapshots(c.get('session').accountId)));
  app.get('/v1/profile/head', sess, async (c) => c.json(await domain.getHead(c.get('session').accountId)));
  app.get('/v1/profile/snapshots/:id', sess, async (c) => c.json(await domain.getSnapshot(c.get('session').accountId, c.req.param('id'))));
  app.put(
    '/v1/profile/snapshots',
    bodyLimit({ maxSize: deps.maxBodyBytes ?? 12 * 1024 * 1024, onError: () => fail('payload_too_large') }),
    sess,
    async (c) => {
      const s = await domain.putSnapshot(c.get('session'), await jsonBody(c), c.req.header('if-match') ?? null);
      c.header('etag', `"${s.id}"`);
      return c.json(s, 201);
    },
  );
  app.delete('/v1/profile/snapshots', sess, async (c) => c.json(await domain.deleteSnapshots(c.get('session').accountId)));

  if (deps.testHooks === true) {
    app.post('/v1/test-hooks/snapshots', sess, async (c) => {
      const { AccountDomain } = await import('@cordis-accounts/domain');
      const unchecked = new AccountDomain({ store: domain.store, blobs: domain.blobs, validator: { async validate() { return { ok: true }; } } });
      const body = await jsonBody(c) as { parentId?: unknown };
      const head = (await domain.getHead(c.get('session').accountId)).snapshotId;
      return c.json(await unchecked.putSnapshot(c.get('session'), body, `"${head ?? ''}"`), 201);
    });
  }

  // ---- sessions (brave/accounts: list, DELETE /sessions/{id})
  app.delete('/v1/sessions/:id', sess, async (c) => c.json(await domain.revokeSession(c.get('session').accountId, c.req.param('id'))));
  // Compatibility for callers of the early self-hosted draft; authorization stays in the trunk.
  app.post('/v1/sessions/:id/revoke', sess, async (c) => c.json(await domain.revokeSession(c.get('session').accountId, c.req.param('id'))));
  app.post('/v1/sessions/revoke-others', sess, async (c) => {
    const body = (await jsonBody(c)) as { includeDevices?: unknown };
    if (body === null || typeof body !== 'object') fail('invalid_request', { reason: 'body' });
    if (body.includeDevices !== undefined && typeof body.includeDevices !== 'boolean') fail('invalid_request', { reason: 'includeDevices' });
    const s = c.get('session');
    return c.json(await domain.revokeOtherSessions(s.accountId, s.sessionId, { includeDevices: body.includeDevices === true }));
  });

  // ---- service features
  const svc = deps.services;
  if (svc) {
    const bodyField = async (c: Context, ...names: string[]): Promise<Record<string, unknown>> => {
      const body = await jsonBody(c);
      if (body === null || typeof body !== 'object' || Array.isArray(body)) fail('invalid_request', { reason: 'body' });
      for (const n of names) if (typeof (body as Record<string, unknown>)[n] !== 'string') fail('invalid_request', { reason: n });
      return body as Record<string, unknown>;
    };
    app.get('/v1/services', (c) => c.json(svc.listServices()));
    app.get('/v1/services/jwks.json', async (c) => { await svc.refreshSigningKeys(); return c.json(svc.jwks()); });
    app.post('/v1/service-tokens', sess, async (c) => {
      const body = await bodyField(c, 'service');
      return c.json(await svc.issueServiceToken(c.get('session'), body.service), 201);
    });
    // pub: a registered service checks a token for its own audience (and that the session is still live).
    app.post('/v1/service-tokens/verify', async (c) => {
      const body = await bodyField(c, 'service', 'token');
      return c.json(await svc.verifyServiceToken(body.token, body.service));
    });
    app.get('/v1/keys', sess, async (c) => c.json(await svc.listKeySlots(c.get('session').accountId)));
    app.get('/v1/keys/:service', sess, async (c) => c.json(await svc.listKeySlots(c.get('session').accountId, c.req.param('service'))));
    app.get('/v1/keys/:service/:keyName', sess, async (c) =>
      c.json(await svc.getKeySlot(c.get('session').accountId, c.req.param('service'), c.req.param('keyName'))),
    );
    app.put('/v1/keys/:service/:keyName', sess, async (c) => {
      const body = await bodyField(c, 'keyMaterial');
      return c.json(await svc.putKeySlot(c.get('session').accountId, c.req.param('service'), c.req.param('keyName'), body.keyMaterial));
    });
    app.delete('/v1/keys/:service/:keyName', sess, async (c) => {
      await svc.deleteKeySlot(c.get('session').accountId, c.req.param('service'), c.req.param('keyName'));
      return c.json({ ok: true });
    });
  }

  return app;
}
