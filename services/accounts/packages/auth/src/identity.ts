// Identity rules shared by mock and live providers. Runtime-neutral: Web APIs only.
//
// - Only google and github are admitted (validateUserInfo refuses everything else).
// - The account subject is google `sub` or String(github numeric id). Never an email.
// - The Better Auth `user.email` column is UNIQUE, and its stock OAuth flow matches users by
//   email. Two people who share an email (fixtures: ada and bram) would collide: with
//   disableImplicitLinking the second sign-in is refused instead of getting its own account.
//   The local user row therefore stores a random opaque placeholder, and the provider email
//   never drives identity. A fresh placeholder also permits a previously unlinked provider
//   to create a separate account instead of finding its former user's unique email row.
import { newId, type Provider } from '@cordis-accounts/contracts';

export const ADMITTED_PROVIDERS = ['google', 'github'] as const satisfies readonly Provider[];

export function isAdmittedProvider(id: unknown): id is Provider {
  return typeof id === 'string' && (ADMITTED_PROVIDERS as readonly string[]).includes(id);
}

/** Domain reserved for placeholder addresses (RFC 2606 `.invalid`), never deliverable. */
export const PLACEHOLDER_EMAIL_DOMAIN = 'example.invalid';

/**
 * The placeholder stored in Better Auth's unique `user.email` column. Identity lookup uses
 * the provider account row, so this must never be stable across new account creation.
 */
export function placeholderEmail(): string {
  return `u-${randomBase32(32)}@${PLACEHOLDER_EMAIL_DOMAIN}`;
}

export function isPlaceholderEmail(email: string): boolean {
  // Recognize existing placeholder rows too; the old values are never generated again.
  return /^(u-[a-z2-7]{32}|subject\+(google|github)-[A-Za-z0-9_-]+)@example\.invalid$/.test(email);
}

/** Subject for a provider profile: google `sub`, github String(numeric id). */
export function subjectOf(provider: Provider, profile: Record<string, unknown>): string {
  if (provider === 'google') {
    const sub = profile.sub;
    if (typeof sub !== 'string' || sub.length === 0) throw new Error('google profile has no sub');
    return sub;
  }
  const id = profile.id;
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
  if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) return id;
  throw new Error('github profile has no numeric id');
}

/**
 * The identity a provider proved, as one sign-in or link sees it: the subject, the name and avatar the provider
 * shows, and the GitHub login. Never an e-mail address.
 */
export interface ProfileIdentity {
  provider: Provider;
  subject: string;
  displayName: string;
  avatarUrl?: string;
  providerLogin?: string;
}

const webUrl = (v: unknown): v is string => {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.username === '' && u.password === '';
  } catch {
    return false;
  }
};

/**
 * Reads a provider profile: GitHub's `/user` (`login`, `name`, `avatar_url`), Google's ID token claims (`name`,
 * `picture`), or the mocks' mapped user (`image`). The name falls back to the GitHub login. Throws on a bad subject.
 */
export function identityOf(provider: Provider, profile: Record<string, unknown>): ProfileIdentity {
  const subject = subjectOf(provider, profile);
  const login = provider === 'github' && typeof profile.login === 'string' && profile.login.trim() ? profile.login.trim() : undefined;
  const name = typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim() : (login ?? '');
  const avatarUrl = [profile.avatar_url, profile.picture, profile.image].find(webUrl);
  return { provider, subject, displayName: name, ...(avatarUrl ? { avatarUrl } : {}), ...(login ? { providerLogin: login } : {}) };
}

/**
 * Identities proved by a provider callback but not yet linked, held until Better Auth's `account.create.after`
 * hook takes them in the same process (the first sign-in, or a link). At most PENDING_IDENTITIES_MAX are held:
 * an older one is dropped, and its link then starts from the Better Auth user's name and avatar alone.
 */
export const PENDING_IDENTITIES_MAX = 100;

export class PendingIdentities {
  readonly #held = new Map<string, ProfileIdentity>();

  hold(identity: ProfileIdentity): void {
    const key = `${identity.provider}:${identity.subject}`;
    this.#held.delete(key);
    this.#held.set(key, identity);
    while (this.#held.size > PENDING_IDENTITIES_MAX) this.#held.delete(this.#held.keys().next().value as string);
  }

  take(provider: Provider, subject: string): ProfileIdentity | undefined {
    const key = `${provider}:${subject}`;
    const identity = this.#held.get(key);
    this.#held.delete(key);
    return identity;
  }
}

/** Better Auth `advanced.database.generateId`: `acct_` for users, `link_` for provider links. */
export function generateId({ model }: { model: string; size?: number | undefined }): string {
  if (model === 'user') return newId('acct');
  if (model === 'account') return newId('link');
  // session, verification, deviceCode, ...: opaque random ids, not part of the contracts.
  return randomBase32(32);
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
function randomBase32(n: number): string {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += BASE32[b & 31];
  return s;
}

/** Decode a JWT payload without verifying it. Only for tokens Better Auth already verified. */
export function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const part = jwt.split('.')[1];
  if (!part) throw new Error('not a JWT');
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const payload: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!payload || typeof payload !== 'object') throw new Error('JWT payload is not an object');
  return payload as Record<string, unknown>;
}
