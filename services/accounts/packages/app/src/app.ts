// createApp(deps): the /v1/* account API as a Hono app over the domain. Runtime-neutral: the same app
// object serves on @hono/node-server (`serve({ fetch: app.fetch })`) and on Workers (`export default app`).
// Authentication is injected (SessionResolver); Better Auth plugs in through it.
// createAuthRoutes(deps): the /api/auth/* routes in front of Better Auth's handler, shared by both variants: what a
// server's credential may call there, the rate limits, the device-code request's details and the fresh sign-in a
// link needs.
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  CONTRACTS_VERSION,
  DEVICE_HOSTNAME_MAX,
  DeviceRequest,
  FRESH_SIGNIN_SECONDS,
  PLUGIN_LIST_MAX_BYTES,
  Provider,
  type PluginList,
  type TakeoverOffer,
} from '@cordis-accounts/contracts';
import {
  DomainError,
  SKILL_BODY_MAX_BYTES,
  SYNC_SMALL_BODY_MAX_BYTES,
  isDomainError,
  type AccountDomain,
  type Principal,
  type ProviderIdentity,
} from '@cordis-accounts/domain';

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

/**
 * Short-lived records the auth layer keeps for the service (Better Auth's verification rows): a device-code request's
 * details and a takeover offer. `find` and `consume` answer null for an expired record; `consume` is single-use.
 */
export interface Verifications {
  put(identifier: string, value: string, expiresAt: Date): Promise<void>;
  find(identifier: string): Promise<{ value: string; expiresAt: Date } | null>;
  consume(identifier: string): Promise<{ value: string; expiresAt: Date } | null>;
  remove(identifier: string): Promise<void>;
}

export interface AppDeps {
  domain: AccountDomain;
  sessions: SessionResolver;
  /** Origins allowed to send state-changing cookie requests (the service origin). */
  trustedOrigins: string[];
  mode?: 'mock' | 'live';
  version?: string;
  /** Where takeover offers are kept; without it there are none (`/v1/me/takeover` is not_found). */
  verifications?: Verifications;
}

type Env = { Variables: { session: ResolvedSession } };

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * All a server's credential may do before the server registers: learn whose account it joined, and register. Until
 * then the server is not on the account page, so the person could not remove it.
 */
export const UNREGISTERED_DEVICE_ROUTES: ReadonlySet<string> = new Set(['GET /v1/me', 'POST /v1/devices/register']);

/** On every response of the API and the auth routes: HTTPS only from now on (a year), and no type sniffing. */
export const STRICT_TRANSPORT_SECURITY = 'max-age=31536000; includeSubDomains';
export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'strict-transport-security': STRICT_TRANSPORT_SECURITY,
  'x-content-type-options': 'nosniff',
});

/** Sets headers on a response, copying it first when its headers are immutable (a fetched or redirect response). */
export function withHeaders(res: Response, headers: Readonly<Record<string, string>>): Response {
  try {
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  } catch {
    const copy = new Response(res.body, res);
    for (const [k, v] of Object.entries(headers)) copy.headers.set(k, v);
    return copy;
  }
}

/** The fresh sign-in rule: a browser session younger than FRESH_SIGNIN_SECONDS. */
export function isFresh(s: Pick<Principal, 'createdAt'>, now = Date.now()): boolean {
  return now - Date.parse(s.createdAt) < FRESH_SIGNIN_SECONDS * 1000;
}

/**
 * Whether an If-None-Match header matches `etag`, so that a GET answers 304: `*`, or a list naming the tag, compared
 * weakly as RFC 9110 section 13.1.2 asks for this header (`W/"3"` matches `"3"`). Every caller has a representation
 * to answer with, so `*` always matches. Tags are read whole, quotes included, so a comma inside one does not split it.
 */
export function noneMatch(header: string | null | undefined, etag: string): boolean {
  if (!header) return false;
  const opaque = (tag: string) => (tag.startsWith('W/') ? tag.slice(2) : tag);
  const want = opaque(etag);
  for (const [tag] of header.matchAll(/\*|(?:W\/)?"[^"]*"/g)) if (tag === '*' || opaque(tag) === want) return true;
  return false;
}

/** How long a takeover offer waits for the person's "are you sure?", in seconds. */
export const TAKEOVER_OFFER_SECONDS = 600;
const takeoverKey = (accountId: string) => `takeover:${accountId}`;

/**
 * Called when a signed-in person's link proved `identity`, which another account holds: keep the offer to take that
 * account over until the person answers it (`/v1/me/takeover`), or until it expires.
 */
export async function recordTakeoverOffer(verifications: Verifications, accountId: string, identity: Pick<ProviderIdentity, 'provider' | 'subject'>): Promise<void> {
  await verifications.remove(takeoverKey(accountId));
  const value = JSON.stringify({ provider: identity.provider, subject: identity.subject });
  await verifications.put(takeoverKey(accountId), value, new Date(Date.now() + TAKEOVER_OFFER_SECONDS * 1000));
}

function offerOf(v: { value: string } | null): { provider: Provider; subject: string } | null {
  if (!v) return null;
  try {
    const o = JSON.parse(v.value) as { provider?: unknown; subject?: unknown };
    const provider = Provider.safeParse(o.provider);
    return provider.success && typeof o.subject === 'string' && o.subject ? { provider: provider.data, subject: o.subject } : null;
  } catch {
    return null;
  }
}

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
    const rec = await domain.observeSession(s); // throws device_revoked / session_revoked / unauthorized
    if (s.kind === 'device' && !rec.deviceId && !UNREGISTERED_DEVICE_ROUTES.has(`${c.req.method} ${c.req.path}`)) fail('forbidden', { reason: 'device_not_registered' });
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

  /** Browser-only routes: a browser's cookie session. A server's credential can never reach them. */
  const browser: MiddlewareHandler<Env> = async (c, next) => {
    const s = c.get('session');
    if (s.via !== 'cookie' || s.kind !== 'browser') fail('browser_session_required');
    await next();
  };

  /** A browser sign-in within the last FRESH_SIGNIN_SECONDS; otherwise the page asks for a fresh sign-in. */
  const requireFresh = (s: ResolvedSession): void => {
    if (!isFresh(s)) fail('session_not_fresh', { maxAge: FRESH_SIGNIN_SECONDS });
  };
  const fresh: MiddlewareHandler<Env> = async (c, next) => {
    requireFresh(c.get('session'));
    await next();
  };

  app.use('*', async (c, next) => {
    await next();
    c.res = withHeaders(c.res, SECURITY_HEADERS);
  });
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
  app.post('/v1/me/links/:id/unlink', sess, browser, fresh, async (c) => {
    await domain.unlinkProvider(c.get('session').accountId, c.req.param('id'));
    return c.json({ ok: true });
  });
  // Better Auth compatibility: keep direct callers inside the same last-provider and auth-row
  // deletion policy. Variants mount this explicit route before their Better Auth wildcard.
  app.post('/api/auth/unlink-account', sess, browser, fresh, async (c) => {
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
  // The one deletion route: everything of the account goes, the auth layer's rows included (see AccountDomain).
  app.delete('/v1/me', sess, browser, fresh, async (c) => c.json({ ok: true, ...(await domain.deleteAccount(c.get('session').accountId)) }));
  app.get('/v1/sessions', sess, async (c) => {
    const s = c.get('session');
    return c.json(await domain.listSessions(s.accountId, s.sessionId));
  });

  /** Refuses a larger body, by the length it declares or while it is read. */
  const limit = (maxSize: number) =>
    bodyLimit({ maxSize, onError: () => fail('payload_too_large', { limit: 'bytes', max: maxSize }) });

  // ---- devices
  app.post('/v1/devices/register', sess, deviceBearer, limit(SYNC_SMALL_BODY_MAX_BYTES), async (c) => {
    const device = await domain.registerDevice(c.get('session'), await jsonBody(c));
    return c.json(device, 201);
  });
  app.get('/v1/devices', sess, async (c) => c.json(await domain.listDevices(c.get('session').accountId)));
  // A server signs itself out here (its own device only); a browser removes a server after a fresh sign-in.
  app.post('/v1/devices/:id/revoke', sess, async (c) => {
    const s = c.get('session');
    if (s.kind === 'device') return c.json(await domain.signOutDevice(s, c.req.param('id')));
    if (s.via !== 'cookie') fail('browser_session_required');
    requireFresh(s);
    return c.json(await domain.revokeDevice(s.accountId, c.req.param('id')));
  });
  app.post('/v1/devices/:id/heartbeat', sess, deviceBearer, async (c) => c.json(await domain.heartbeat(c.get('session'), c.req.param('id'))));

  // ---- sessions (brave/accounts: list, DELETE /sessions/{id})
  /** A server may end only its own session; a browser ends a server's session (removing the server) after a fresh sign-in. */
  const revokeSession = async (c: Context<Env>) => {
    const s = c.get('session');
    const id = c.req.param('id') ?? '';
    if (s.kind === 'device') {
      if (id !== s.sessionId) fail('browser_session_required');
    } else {
      if (s.via !== 'cookie') fail('browser_session_required');
      if ((await domain.getSession(s.accountId, id)).kind === 'device') requireFresh(s);
    }
    return c.json(await domain.revokeSession(s.accountId, id));
  };
  app.delete('/v1/sessions/:id', sess, revokeSession);
  // Compatibility for callers of the early self-hosted draft; authorization stays in the trunk.
  app.post('/v1/sessions/:id/revoke', sess, revokeSession);
  app.post('/v1/sessions/revoke-others', sess, browser, limit(SYNC_SMALL_BODY_MAX_BYTES), async (c) => {
    const body = (await jsonBody(c)) as { includeDevices?: unknown };
    if (body === null || typeof body !== 'object') fail('invalid_request', { reason: 'body' });
    if (body.includeDevices !== undefined && typeof body.includeDevices !== 'boolean') fail('invalid_request', { reason: 'includeDevices' });
    const s = c.get('session');
    if (body.includeDevices === true) requireFresh(s);
    return c.json(await domain.revokeOtherSessions(s.accountId, s.sessionId, { includeDevices: body.includeDevices === true }));
  });

  // ---- taking over an empty account: a link proved a sign-in another account holds (see recordTakeoverOffer)
  app.get('/v1/me/takeover', sess, browser, async (c) => {
    const s = c.get('session');
    const found = deps.verifications ? await deps.verifications.find(takeoverKey(s.accountId)) : null;
    const offer = offerOf(found);
    if (!found || !offer) fail('not_found');
    const check = await domain.takeoverCheck(s.accountId, offer.provider, offer.subject);
    const body: TakeoverOffer = { ...check, expiresAt: found.expiresAt.toISOString() };
    return c.json(body);
  });
  app.post('/v1/me/takeover', sess, browser, fresh, async (c) => {
    const s = c.get('session');
    const offer = offerOf(deps.verifications ? await deps.verifications.consume(takeoverKey(s.accountId)) : null);
    if (!offer) fail('not_found');
    const link = await domain.takeOver(s.accountId, offer.provider, offer.subject);
    return c.json({ ok: true, link });
  });
  app.delete('/v1/me/takeover', sess, browser, async (c) => {
    await deps.verifications?.remove(takeoverKey(c.get('session').accountId));
    return c.json({ ok: true });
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
    limit(PLUGIN_LIST_MAX_BYTES),
    async (c) => {
      const { written, list } = await domain.putPluginList(c.get('session'), c.req.header('if-match') ?? null, await jsonBody(c));
      return listed(c, list, written ? 200 : 412);
    },
  );

  // ---- agencies, skills and keys (domain/src/sync.ts). Reads of agencies and skills are open to the account's
  // sessions; every write, and every /v1/keys request, takes a server's own credential. A /v1/keys body is never
  // logged anywhere: it is ciphertext, but it is still nobody's business.
  const sync = () => domain.sync ?? fail('not_found');
  /** Answers 304 when If-None-Match matches the current ETag (see noneMatch), the body with its ETag otherwise. */
  const tagged = (c: Context<Env>, etag: string, body: unknown, status: 200 | 201 = 200) => {
    c.header('etag', etag);
    if (noneMatch(c.req.header('if-none-match'), etag)) return c.body(null, 304);
    return c.json(body, status);
  };
  const stale = (c: Context<Env>, current: unknown, etag: string | null) => {
    if (etag) c.header('etag', etag);
    return c.json({ error: 'precondition_failed', current }, 412);
  };
  const skillTag = (s: { revision: number } | null) => (s ? `"${s.revision}"` : null);

  app.get('/v1/agencies', sess, async (c) => {
    const list = await sync().listAgencies(c.get('session').accountId);
    return tagged(c, `"${list.revision}.${list.keysRevision}"`, list);
  });
  app.put('/v1/agencies/:agency', sess, deviceBearer, limit(SYNC_SMALL_BODY_MAX_BYTES), async (c) => {
    const { created, ...out } = await sync().createAgency(c.get('session'), c.req.param('agency'), await jsonBody(c));
    return c.json(out, created ? 201 : 200);
  });
  app.put('/v1/agencies/:agency/keys', sess, deviceBearer, limit(SYNC_SMALL_BODY_MAX_BYTES), async (c) =>
    c.json(await sync().assignKeys(c.get('session'), c.req.param('agency'), await jsonBody(c))),
  );
  app.get('/v1/agencies/:agency/skills', sess, async (c) => {
    const content = c.req.query('content') === '1';
    const list = await sync().listSkills(c.get('session').accountId, c.req.param('agency'), content);
    return tagged(c, content ? `"${list.revision}+content"` : `"${list.revision}"`, list);
  });
  app.get('/v1/agencies/:agency/skills/:skill', sess, async (c) => {
    const skill = await sync().getSkill(c.get('session').accountId, c.req.param('agency'), c.req.param('skill'));
    return tagged(c, `"${skill.revision}"`, skill);
  });
  app.put('/v1/agencies/:agency/skills/:skill', sess, deviceBearer, limit(SKILL_BODY_MAX_BYTES), async (c) => {
    const r = await sync().putSkill(c.get('session'), c.req.param('agency'), c.req.param('skill'), c.req.header('if-match'), await jsonBody(c));
    if (!r.written) return stale(c, r.current, skillTag(r.current));
    c.header('etag', `"${r.value.revision}"`);
    return c.json(r.value);
  });
  app.delete('/v1/agencies/:agency/skills/:skill', sess, deviceBearer, async (c) => {
    const r = await sync().deleteSkill(c.get('session'), c.req.param('agency'), c.req.param('skill'), c.req.header('if-match'));
    if (!r.written) return stale(c, r.current, skillTag(r.current));
    c.header('etag', `"${r.value.revision}"`);
    return c.json(r.value);
  });

  app.get('/v1/keys', sess, deviceBearer, async (c) => {
    const keys = await sync().getKeys(c.get('session'));
    return tagged(c, `"${keys.revision}"`, keys);
  });
  // Registered before /v1/keys/:name: `vault` is not a key name.
  app.put('/v1/keys/vault', sess, deviceBearer, limit(SYNC_SMALL_BODY_MAX_BYTES), async (c) => {
    const r = await sync().putVault(c.get('session'), c.req.header('if-match'), await jsonBody(c));
    if (!r.written) return stale(c, r.current, r.current ? `"${r.current.revision}"` : null);
    c.header('etag', `"${r.value.revision}"`);
    return c.json({ revision: r.value.revision });
  });
  app.put('/v1/keys/:name', sess, deviceBearer, limit(SYNC_SMALL_BODY_MAX_BYTES), async (c) =>
    c.json(await sync().putKey(c.get('session'), c.req.param('name'), await jsonBody(c))),
  );
  app.delete('/v1/keys/:name', sess, deviceBearer, async (c) => c.json(await sync().deleteKey(c.get('session'), c.req.param('name'))));

  return app;
}

// ---------------------------------------------------------------------------------------------- /api/auth/*

/** Cloudflare's Workers rate-limit binding, or an equivalent. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** No limit: what the self-hosted variant uses unless it is given one. */
export const NO_RATE_LIMIT: RateLimiter = { limit: async () => ({ success: true }) };

/**
 * A fixed window per key, in memory: the self-hosted stand-in for the rate-limit binding (which counts per Cloudflare
 * location). At most MEMORY_RATE_LIMIT_KEYS keys are held; past that, finished windows are dropped first.
 */
export const MEMORY_RATE_LIMIT_KEYS = 10_000;
export class MemoryRateLimiter implements RateLimiter {
  readonly #windows = new Map<string, { start: number; count: number }>();
  readonly #max: number;
  readonly #periodMs: number;
  readonly #clock: () => number;
  constructor(opts: { limit: number; periodSeconds: number; clock?: () => number }) {
    this.#max = opts.limit;
    this.#periodMs = opts.periodSeconds * 1000;
    this.#clock = opts.clock ?? (() => Date.now());
  }
  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    const now = this.#clock();
    let w = this.#windows.get(key);
    if (!w || now - w.start >= this.#periodMs) {
      w = { start: now, count: 0 };
      this.#windows.delete(key);
      this.#windows.set(key, w);
    }
    w.count++;
    if (this.#windows.size > MEMORY_RATE_LIMIT_KEYS) {
      for (const [k, v] of this.#windows) if (now - v.start >= this.#periodMs) this.#windows.delete(k);
      while (this.#windows.size > MEMORY_RATE_LIMIT_KEYS) this.#windows.delete(this.#windows.keys().next().value as string);
    }
    return { success: w.count <= this.#max };
  }
}

/** Where a request came from: the client's address and, on Cloudflare, its rough location. */
export interface ClientInfo {
  ip: string | null;
  location: DeviceRequest['location'];
}

export interface AuthRoutesDeps {
  /** Better Auth's handler. */
  handler: (request: Request) => Response | Promise<Response>;
  sessions: SessionResolver;
  verifications: Verifications;
  /** Keyed on the client's address, per kind of request: device-code requests, user-code lookups, sign-in starts. */
  limiter: RateLimiter;
  client: (c: Context) => ClientInfo;
  /** The /v1 app: `POST /api/auth/unlink-account` is answered there, under the domain's rules. */
  v1: { fetch: (request: Request) => Response | Promise<Response> };
}

/**
 * The only Better Auth routes a bearer credential (a server's) may call: read and end its own session, and the two
 * steps of the device sign-in. Linking, approving another device, revoking sessions and the rest need a browser.
 */
export const BEARER_AUTH_PATHS: ReadonlySet<string> = new Set(['/api/auth/get-session', '/api/auth/sign-out', '/api/auth/device/code', '/api/auth/device/token']);

/** Rate-limited kinds of request, each counted on its own. */
export type LimitedRequest = 'device-code' | 'user-code' | 'sign-in';

const deviceRequestKey = (userCode: string) => `device-request:${userCode}`;
/** Which user code a device code was issued with, kept under a digest of the device code (a credential). */
async function deviceCodeKey(deviceCode: string): Promise<string> {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(deviceCode));
  return `device-code:${[...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
/** Better Auth's normal form of a default-alphabet user code. */
const normalUserCode = (raw: string) => raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

/** The host name a device-code request carries: printable ASCII, at most DEVICE_HOSTNAME_MAX characters; else none. */
export function hostnameOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 && t.length <= DEVICE_HOSTNAME_MAX && /^[\x20-\x7e]+$/.test(t) ? t : null;
}

/** A form-encoded or JSON request body as a plain record, read from a copy. The media type is read as Better Auth reads it: in any case. */
async function bodyFields(request: Request): Promise<Record<string, unknown>> {
  const text = await request.clone().text();
  if ((request.headers.get('content-type') ?? '').toLowerCase().includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(text));
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * What a rate limit counts a client by: an IPv4 address whole, an IPv6 address by its /64 (the block one subscriber
 * is given, inside which a client may pick any address), an IPv4-mapped IPv6 address as its IPv4 address.
 */
export function rateLimitAddress(ip: string | null): string {
  if (!ip) return 'unknown';
  const addr = ip.trim().toLowerCase().replace(/%.*$/, '');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (mapped) return mapped[1];
  if (!addr.includes(':')) return addr;
  const halves = addr.split('::');
  if (halves.length > 2) return addr;
  const groups = (part: string) => (part ? part.split(':') : []).flatMap((g) => (g.includes('.') ? ['0', '0'] : [g]));
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const all = [...head, ...Array<string>(Math.max(0, fill)).fill('0'), ...tail];
  if (fill < 0 || (halves.length === 2 && fill === 0) || all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return addr;
  return `${all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/** The largest body an /api/auth request may carry: each one is a few fields (a code, a provider, a host name). */
export const AUTH_BODY_MAX_BYTES = 16 * 1024;

/** On every /api/auth response: the security headers, and never cached (sessions, a code's asking machine, sign-in starts). */
const AUTH_HEADERS: Readonly<Record<string, string>> = Object.freeze({ ...SECURITY_HEADERS, 'cache-control': 'no-store' });

/**
 * Refuses an /api/auth request whose body is over AUTH_BODY_MAX_BYTES before it is read: by the length it declares or, when
 * it declares none, as soon as the read passes the limit. `createAuthRoutes` applies it; a composition that reads a body
 * ahead of those routes puts it first there too.
 */
export const authBodyLimit: MiddlewareHandler = bodyLimit({
  maxSize: AUTH_BODY_MAX_BYTES,
  onError: (c) => c.json({ error: 'payload_too_large', limit: 'bytes', max: AUTH_BODY_MAX_BYTES }, 413, AUTH_HEADERS),
});

export function createAuthRoutes(deps: AuthRoutesDeps): Hono {
  const app = new Hono();
  const forward = (c: Context) => deps.handler(c.req.raw);

  const limit = (kind: LimitedRequest): MiddlewareHandler => async (c, next) => {
    const { ip } = deps.client(c);
    if (!(await deps.limiter.limit({ key: `${kind}:${rateLimitAddress(ip)}` })).success) {
      return c.json({ error: 'too_many_requests' }, 429, { 'retry-after': '60', 'cache-control': 'no-store' });
    }
    await next();
  };

  app.onError((err, c) => {
    if (isDomainError(err)) return c.json(err.toJSON(), err.status as 400);
    return c.json({ error: 'internal' }, 500);
  });

  app.use('/api/auth/*', async (c, next) => {
    if (!BEARER_AUTH_PATHS.has(c.req.path)) {
      // A server's credential is held to those paths however it arrives: as a bearer, or as the session cookie Better
      // Auth hands back with a renewal (the bearer plugin answers a renewed session with a signed cookie).
      const serverCredential =
        /^Bearer\s/i.test(c.req.header('authorization') ?? '') ||
        (c.req.header('cookie') !== undefined && (await deps.sessions.resolve(c.req.raw).catch(() => null))?.kind === 'device');
      if (serverCredential) return withHeaders(c.json({ error: 'browser_session_required' }, 403), AUTH_HEADERS);
    }
    await next();
    c.res = withHeaders(c.res, AUTH_HEADERS);
  });
  // Anyone can call these routes, signed in or not: a larger body is refused before it is read or passed on.
  app.use('/api/auth/*', authBodyLimit);

  // The device asks for a code: keep the host name it sends, where it asked from and when, for the approval page.
  app.post('/api/auth/device/code', limit('device-code'), async (c) => {
    const fields = await bodyFields(c.req.raw);
    // Better Auth would bind the code to any user id the (unauthenticated) caller names; only the approver binds it.
    if (fields.user_id !== undefined) fail('invalid_request', { reason: 'user_id' });
    const res = await forward(c);
    if (res.status !== 200) return res;
    const issued = (await res.clone().json()) as { device_code?: unknown; user_code?: unknown; expires_in?: unknown };
    if (typeof issued.device_code === 'string' && typeof issued.user_code === 'string' && typeof issued.expires_in === 'number') {
      const request: DeviceRequest = { hostname: hostnameOf(fields.hostname), ...deps.client(c), requestedAt: new Date().toISOString() };
      const expiresAt = new Date(Date.now() + issued.expires_in * 1000);
      await deps.verifications.put(deviceRequestKey(issued.user_code), JSON.stringify(request), expiresAt);
      await deps.verifications.put(await deviceCodeKey(issued.device_code), issued.user_code, expiresAt);
    }
    return res;
  });

  // The device collects its credential: the request's details have served their purpose and go.
  app.post('/api/auth/device/token', async (c) => {
    const { device_code: deviceCode } = await bodyFields(c.req.raw);
    const res = await forward(c);
    if (res.status === 200 && typeof deviceCode === 'string') {
      const key = await deviceCodeKey(deviceCode);
      const userCode = await deps.verifications.find(key);
      if (userCode) await deps.verifications.remove(deviceRequestKey(userCode.value));
      await deps.verifications.remove(key);
    }
    return res;
  });

  // The approval page looks the code up: the person it is bound to also gets the request's details.
  app.get('/api/auth/device', limit('user-code'), async (c) => {
    const res = await forward(c);
    if (res.status !== 200) return res;
    const body = (await res.clone().json()) as Record<string, unknown>;
    if (typeof body.client_id !== 'string') return res; // Better Auth shows the client only to the person the code is bound to
    const found = await deps.verifications.find(deviceRequestKey(normalUserCode(c.req.query('user_code') ?? '')));
    let request: DeviceRequest | null = null;
    try {
      const parsed = found ? DeviceRequest.safeParse(JSON.parse(found.value)) : null;
      if (parsed?.success) request = parsed.data;
    } catch {
      request = null;
    }
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    return new Response(JSON.stringify({ ...body, request }), { status: 200, headers });
  });
  // Approving needs the request's details: without them the page offers Deny only, and the service refuses the same.
  app.post('/api/auth/device/approve', limit('user-code'), async (c) => {
    const { userCode } = await bodyFields(c.req.raw);
    const details = typeof userCode === 'string' ? await deps.verifications.find(deviceRequestKey(normalUserCode(userCode))) : null;
    if (!details) fail('invalid_request', { reason: 'request_details' });
    return forward(c);
  });
  app.post('/api/auth/device/deny', limit('user-code'), forward);

  app.post('/api/auth/sign-in/social', limit('sign-in'), forward);
  app.post('/api/auth/sign-in/oauth2', limit('sign-in'), forward);
  // Linking another sign-in needs a fresh browser sign-in (the bearer case is refused above).
  const linkStart: MiddlewareHandler = async (c, next) => {
    const s = await deps.sessions.resolve(c.req.raw);
    if (s && !isFresh(s)) fail('session_not_fresh', { maxAge: FRESH_SIGNIN_SECONDS });
    await next();
  };
  app.post('/api/auth/link-social', limit('sign-in'), linkStart, forward);
  app.post('/api/auth/oauth2/link', limit('sign-in'), linkStart, forward);

  app.post('/api/auth/unlink-account', (c) => deps.v1.fetch(c.req.raw));
  app.on(['GET', 'POST'], '/api/auth/*', forward);
  return app;
}
