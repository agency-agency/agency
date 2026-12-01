// GET /v1/signin-options and POST /v1/waitlist on the shared app, over the in-memory
// stores. The waitlist has no read route; only the operator reads the table.
import { describe, expect, it } from 'vitest';
import { AccountDomain, MemoryBlobStore, MemoryStore, MemoryWaitlistStore, normaliseWaitlistEmail } from '@cordis-accounts/domain';
import { createApp, type SignInOptions } from '../src/index.ts';

const ORIGIN = 'http://127.0.0.1:4800';
const WAITLIST: SignInOptions = { providers: [{ provider: 'github', state: 'enabled' }, { provider: 'google', state: 'waitlist' }], inviteOnly: true };
const BOTH: SignInOptions = { providers: [{ provider: 'github', state: 'enabled' }, { provider: 'google', state: 'enabled' }], inviteOnly: false };

function setup(signIn: SignInOptions | undefined, withStore = true) {
  const domain = new AccountDomain({ store: new MemoryStore(), blobs: new MemoryBlobStore() });
  const waitlist = new MemoryWaitlistStore();
  const app = createApp({
    domain,
    sessions: { resolve: async () => null },
    trustedOrigins: [ORIGIN],
    mode: 'live',
    ...(signIn ? { signIn } : {}),
    ...(withStore ? { waitlist } : {}),
  });
  const join = (body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
    app.request('/v1/waitlist', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
  return { app, waitlist, join };
}

describe('normaliseWaitlistEmail', () => {
  it('trims and lower-cases a plausible address', () => {
    expect(normaliseWaitlistEmail('  Shared-Person@example.invalid ')).toBe('shared-person@example.invalid');
  });
  it('refuses non-strings, blanks, spaces, missing or repeated @, no dot in the domain, over 254 chars', () => {
    for (const v of [undefined, null, 42, '', '   ', 'a b@example.invalid', 'no-at.example.invalid', 'a@@example.invalid', 'a@b@example.invalid', 'a@localhost', `${'x'.repeat(250)}@example.invalid`]) {
      expect(normaliseWaitlistEmail(v), String(v)).toBeNull();
    }
  });
});

describe('GET /v1/signin-options', () => {
  it('serves the configured options, public and no-store', async () => {
    const res = await setup(WAITLIST).app.request('/v1/signin-options');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(WAITLIST);
  });
  it('without configuration answers both providers enabled and an open beta', async () => {
    const res = await setup(undefined, false).app.request('/v1/signin-options');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(BOTH);
  });
});

describe('POST /v1/waitlist', () => {
  it('records a new address once and answers 202 { ok: true } both times', async () => {
    const t = setup(WAITLIST);
    const first = await t.join({ email: ' Shared-Person@example.invalid ' });
    expect(first.status).toBe(202);
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(await first.json()).toEqual({ ok: true });
    const again = await t.join({ email: 'shared-person@example.invalid' });
    expect(again.status).toBe(202);
    expect(await again.json()).toEqual({ ok: true }); // never says whether the address was already there
    expect([...t.waitlist.entries.keys()]).toEqual(['shared-person@example.invalid']);
    expect(t.waitlist.entries.get('shared-person@example.invalid')!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('refuses an invalid address with 400 invalid_request and records nothing', async () => {
    const t = setup(WAITLIST);
    for (const body of [{}, { email: 'not-an-address' }, { email: 7 }, '[]', 'not json']) {
      const res = await t.join(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_request' });
    }
    expect(t.waitlist.entries.size).toBe(0);
  });

  it('refuses a missing or foreign Origin with 403 csrf', async () => {
    const t = setup(WAITLIST);
    expect((await t.join({ email: 'shared-person@example.invalid' }, {})).status).toBe(403);
    const foreign = await t.join({ email: 'shared-person@example.invalid' }, { origin: 'https://elsewhere.invalid' });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ error: 'csrf' });
    expect(t.waitlist.entries.size).toBe(0);
  });

  it('refuses a body over 2048 bytes with 413 payload_too_large', async () => {
    const t = setup(WAITLIST);
    const res = await t.join({ email: 'shared-person@example.invalid', pad: 'x'.repeat(4096) });
    expect(res.status).toBe(413);
    expect(t.waitlist.entries.size).toBe(0);
  });

  it('is 404 not_found when Google is enabled, unconfigured, or no store is wired', async () => {
    for (const t of [setup(BOTH), setup(undefined), setup(WAITLIST, false)]) {
      const res = await t.join({ email: 'shared-person@example.invalid' });
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: 'not_found' });
    }
  });

  it('has no read route', async () => {
    const t = setup(WAITLIST);
    await t.join({ email: 'shared-person@example.invalid' });
    expect((await t.app.request('/v1/waitlist')).status).toBe(404);
  });
});
