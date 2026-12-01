// JSON calls to the service. Pages talk to /v1/* and /api/auth/* only, same origin, cookie session.
import type { PageEnv } from './dom.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  /** The parsed JSON body of the refusal, when it had one (409 account_not_empty carries `plugins` and `devices`). */
  readonly body: Record<string, unknown> | undefined;
  constructor(status: number, message: string, code?: string, body?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/**
 * What the person is told for a refusal, by its code. A code itself is never shown: a refusal the pages do not know
 * shows the service's own sentence when it sent one, and otherwise a fixed one (`refusalFallback`).
 */
export const REFUSAL_MESSAGES: Readonly<Record<string, string>> = {
  too_many_requests: 'Too many requests from your address. Wait a minute and try again.',
  session_not_fresh: 'This needs a recent sign-in.',
  browser_session_required: 'This can only be done from the account page in a browser, not by a server.',
  unauthorized: 'You are signed out. Sign in again.',
  session_revoked: 'This browser was signed out of the account. Sign in again.',
  not_found: 'That is no longer there. Reload the page to see your account as it is now.',
  last_link: 'Your last sign-in method cannot be removed.',
  provider_already_linked: 'This account already has a sign-in with that provider.',
  link_conflict: 'That sign-in belongs to another account.',
  account_not_empty: 'That account holds plugins or servers, so it cannot be taken over.',
  csrf: 'The request did not come from this page. Reload the page and try again.',
};

/** The sentence for a refusal with no known code and no sentence of its own. */
export function refusalFallback(status: number): string {
  return status >= 500
    ? 'The account service had a problem. Try again in a moment.'
    : 'The account service refused that. Reload the page and try again.';
}

function allowed(path: string): boolean {
  return path.startsWith('/v1/') || path.startsWith('/api/auth/');
}

async function call(env: PageEnv, method: string, path: string, body?: unknown): Promise<unknown> {
  if (!allowed(path)) throw new Error(`pages call /v1/* and /api/auth/* only, not ${path}`);
  const init: RequestInit = { method, credentials: 'same-origin', headers: { accept: 'application/json' } };
  if (body !== undefined) {
    init.headers = { accept: 'application/json', 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await env.fetch(path, init);
  } catch {
    throw new ApiError(0, 'The account service did not answer.');
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const d = (data ?? {}) as { message?: unknown; code?: unknown; error?: unknown };
    const code = typeof d.code === 'string' ? d.code : typeof d.error === 'string' ? d.error : undefined;
    const known = code !== undefined && Object.hasOwn(REFUSAL_MESSAGES, code) ? REFUSAL_MESSAGES[code] : undefined;
    const message = known ?? (typeof d.message === 'string' && d.message.trim() ? d.message : refusalFallback(res.status));
    const body = data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined;
    throw new ApiError(res.status, message, code, body);
  }
  return data;
}

export function getJson<T>(env: PageEnv, path: string): Promise<T> {
  return call(env, 'GET', path) as Promise<T>;
}

export function deleteJson<T>(env: PageEnv, path: string): Promise<T> {
  return call(env, 'DELETE', path) as Promise<T>;
}

export function postJson<T>(env: PageEnv, path: string, body: unknown = {}): Promise<T> {
  return call(env, 'POST', path, body) as Promise<T>;
}

/** Better Auth's get-session answers 200 with null when signed out. */
export interface SessionView {
  session: { id: string; userId?: string; expiresAt?: string };
  user: { id: string; name?: string };
}

export async function getSession(env: PageEnv): Promise<SessionView | null> {
  try {
    const s = await getJson<SessionView | null>(env, '/api/auth/get-session');
    return s && s.session ? s : null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

/** Better Auth sign-in, link-social: answer `{url, redirect}`; the page follows `url`. */
export function redirectTarget(data: unknown): string | null {
  const d = (data ?? {}) as { url?: unknown };
  return typeof d.url === 'string' && d.url.length > 0 ? d.url : null;
}
