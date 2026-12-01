import { createHash, randomBytes } from 'node:crypto';

export const CALLBACK = 'http://127.0.0.1:9/api/auth/oauth2/callback/test';

export async function get(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { redirect: 'manual', ...init });
}

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** Pull the href of the picker button for a user out of the picker HTML (what a browser click would follow). */
export function pickerHref(html: string, userKey: string): string {
  const m = new RegExp(`data-user="${userKey}" href="([^"]+)"`).exec(html);
  if (!m) throw new Error(`no picker button for ${userKey}`);
  return m[1]!.replace(/&amp;/g, '&');
}

export function form(body: Record<string, string>): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() };
}
