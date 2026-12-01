import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { publicDir } from '../src/index.ts';
import type { PageEnv } from '../src/browser/dom.ts';

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

export type Route = { status?: number; body?: unknown; throws?: boolean } | ((call: Call) => { status?: number; body?: unknown });

/** A fake fetch keyed by "METHOD /path" (query included). Unknown routes answer 404. */
export function fakeFetch(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const call = { method, path: input, body };
    calls.push(call);
    const r = routes[`${method} ${input}`];
    if (r === undefined) return new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'not found' }), { status: 404 });
    if (typeof r !== 'function' && r.throws) throw new TypeError('fetch failed');
    const out = typeof r === 'function' ? r(call) : r;
    return new Response(out.body === undefined ? '' : JSON.stringify(out.body), {
      status: out.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, calls, routes };
}

export function loadPage(file: string, pathAndQuery: string) {
  const html = readFileSync(join(publicDir, file), 'utf8');
  const dom = new JSDOM(html, { url: `http://127.0.0.1:4800${pathAndQuery}` });
  return dom;
}

export function makeEnv(dom: JSDOM, f: ReturnType<typeof fakeFetch>) {
  const navigations: string[] = [];
  const env: PageEnv = {
    document: dom.window.document,
    fetch: f.fetch,
    location: dom.window.location,
    navigate: (u) => navigations.push(u),
  };
  return { env, navigations, doc: dom.window.document, win: dom.window };
}

export const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

// ---- Synthetic data (fixtures/users.json people; @example.invalid only) ----

export const EMAIL = 'shared-person@example.invalid';
export const ACCT = 'acct_adafixtureaaaaaaaaaaaaa';
export const SESSION_ID = 'sess-browser-ada-1';

export const linuxReport = JSON.parse(
  readFileSync(new URL('../../contracts/fixtures/capability/linux.json', import.meta.url), 'utf8'),
);
export const darwinReport = JSON.parse(
  readFileSync(new URL('../../contracts/fixtures/capability/darwin.json', import.meta.url), 'utf8'),
);

export const session = {
  session: { id: SESSION_ID, accountId: ACCT, kind: 'browser', current: true, userId: 'u1', expiresAt: '2026-12-04T22:00:00Z' },
  user: { id: 'u1', name: 'Ada Fixture', email: EMAIL },
};

export function account(links: 'google' | 'both' = 'both') {
  const google = {
    id: 'link_googleadaaaaaaaaaaaaaa',
    accountId: ACCT,
    provider: 'google',
    subject: '100000000000000000001',
    providerLogin: 'shared-person',
    emailAtLink: EMAIL,
    linkedAt: '2026-11-04T22:10:00Z',
    lastSeenAt: '2026-11-04T22:10:00Z',
  };
  const github = {
    id: 'link_githubadaaaaaaaaaaaaaa',
    accountId: ACCT,
    provider: 'github',
    subject: '4100001',
    providerLogin: 'ada-gh',
    emailAtLink: EMAIL,
    linkedAt: '2026-11-04T22:20:00Z',
    lastSeenAt: '2026-11-04T22:20:00Z',
  };
  return {
    id: ACCT,
    createdAt: '2026-11-04T22:10:00Z',
    displayName: 'Ada Fixture',
    links: links === 'both' ? [google, github] : [google],
    e2eKeySlot: null,
  };
}

export const devices = [
  {
    id: 'dev_linuxadaaaaaaaaaaaaaaaa',
    accountId: ACCT,
    alias: 'quiet-otter-41',
    sessionId: 'sess-device-a',
    report: linuxReport,
    registeredAt: '2026-11-04T22:30:00Z',
    lastContactAt: '2026-11-04T22:31:00Z',
  },
  {
    id: 'dev_darwinadaaaaaaaaaaaaaaa',
    accountId: ACCT,
    alias: 'brisk-heron-7',
    sessionId: 'sess-device-b',
    report: darwinReport,
    registeredAt: '2026-11-04T22:32:00Z',
    lastContactAt: '2026-11-04T22:33:00Z',
  },
  {
    id: 'dev_oldadaaaaaaaaaaaaaaaaaa',
    accountId: ACCT,
    alias: 'old-pine-3',
    sessionId: 'sess-device-c',
    report: linuxReport,
    registeredAt: '2026-11-04T22:00:00Z',
    lastContactAt: '2026-11-04T22:01:00Z',
    revokedAt: '2026-11-04T22:05:00Z',
  },
];

export const sessions = [
  { id: SESSION_ID, accountId: ACCT, kind: 'browser', current: true, createdAt: '2026-11-04T22:10:00Z', expiresAt: '2026-12-04T22:10:00Z', userAgent: 'test' },
  { id: 'sess-browser-ada-2', accountId: ACCT, kind: 'browser', current: false, createdAt: '2026-11-04T22:12:00Z', expiresAt: '2026-12-04T22:12:00Z' },
  { id: 'sess-device-a', accountId: ACCT, kind: 'device', current: false, deviceId: 'dev_linuxadaaaaaaaaaaaaaaaa', createdAt: '2026-11-04T22:30:00Z', expiresAt: '2026-12-04T22:30:00Z' },
];

export const snapshots = [
  { id: 'snap_firstaaaaaaaaaaaaaaaaa', parentId: null, createdAt: '2026-11-04T22:40:00Z', bytes: 2048, createdByDeviceId: 'dev_linuxadaaaaaaaaaaaaaaaa' },
  { id: 'snap_secondaaaaaaaaaaaaaaaa', parentId: 'snap_firstaaaaaaaaaaaaaaaaa', createdAt: '2026-11-04T22:45:00Z', bytes: 3100, createdByDeviceId: 'dev_linuxadaaaaaaaaaaaaaaaa' },
  { id: 'snap_thirdaaaaaaaaaaaaaaaaa', parentId: 'snap_secondaaaaaaaaaaaaaaaa', createdAt: '2026-11-04T22:50:00Z', bytes: 512, createdByDeviceId: 'dev_goneaaaaaaaaaaaaaaaaaaa' },
];

/** A signed-in service that, deliberately, leaks emails everywhere it could, so the pages' filtering is tested. */
export function signedInRoutes(extra: Record<string, Route> = {}): Record<string, Route> {
  return {
    'GET /v1/health': { body: { ok: true, mode: 'mock', version: '0.1.0' } },
    'GET /api/auth/get-session': { body: session },
    'GET /v1/me': { body: account('both') },
    'GET /v1/me?reveal=1': { body: account('both') },
    'GET /v1/devices': { body: devices },
    'GET /v1/sessions': { body: sessions },
    'GET /v1/profile/snapshots': { body: snapshots },
    'GET /v1/profile/head': { body: { snapshotId: 'snap_thirdaaaaaaaaaaaaaaaaa' } },
    'GET /v1/capabilities/linux': { body: linuxReport },
    'GET /v1/capabilities/darwin': { body: darwinReport },
    ...extra,
  };
}

export function signedOutRoutes(extra: Record<string, Route> = {}): Record<string, Route> {
  return {
    'GET /v1/health': { body: { ok: true, mode: 'mock', version: '0.1.0' } },
    'GET /api/auth/get-session': { body: null },
    'GET /v1/me': { status: 401, body: { code: 'UNAUTHORIZED' } },
    ...extra,
  };
}
