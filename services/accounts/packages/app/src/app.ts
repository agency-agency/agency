// createApp(deps): the /v1/* account API as a Hono app over the domain. Runtime-neutral: the same app
// object serves on @hono/node-server (`serve({ fetch: app.fetch })`) and on Workers (`export default app`).
// Authentication is injected (SessionResolver); Better Auth plugs in through it.
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { CONTRACTS_VERSION, PLUGIN_LIST_MAX_BYTES, type PluginList } from '@cordis-accounts/contracts';
import { DomainError, isDomainError, type AccountDomain, type Principal } from '@cordis-accounts/domain';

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

export interface AppDeps {
  domain: AccountDomain;
  sessions: SessionResolver;
  /** Origins allowed to send state-changing cookie requests (the service origin). */
  trustedOrigins: string[];
  mode?: 'mock' | 'live';
  version?: string;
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

  // ---- account
  app.get('/v1/me', sess, async (c) => c.json(await domain.getAccount(c.get('session').accountId)));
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
    // Better Auth 1.7.29 names its account ROW id (our link_ id), without providerId.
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
  app.post('/v1/devices/:id/heartbeat', sess, deviceBearer, async (c) => c.json(await domain.heartbeat(c.get('session'), c.req.param('id'))));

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

  // ---- plugin list: read by the server or the browser, written by the server over the revision it read
  const listed = (c: Context<Env>, list: PluginList, status: 200 | 412) => {
    c.header('etag', `"${list.revision}"`);
    return c.json(list, status);
  };
  app.get('/v1/plugins', sess, async (c) => listed(c, await domain.getPluginList(c.get('session').accountId), 200));
  app.put(
    '/v1/plugins',
    sess,
    deviceBearer,
    bodyLimit({ maxSize: PLUGIN_LIST_MAX_BYTES, onError: () => fail('payload_too_large', { limit: 'bytes', max: PLUGIN_LIST_MAX_BYTES }) }),
    async (c) => {
      const { written, list } = await domain.putPluginList(c.get('session'), c.req.header('if-match') ?? null, await jsonBody(c));
      return listed(c, list, written ? 200 : 412);
    },
  );

  return app;
}
