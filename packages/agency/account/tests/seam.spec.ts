// Donors: account.spec.ts here (the plugin over a fake ctx and the fake service, signed in through the device-code flow; a record found at start) and core.ts here (a real Cordis core with this plugin), themselves from cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/host-plugin.test.ts.
// Changed: new file. The account seam: the service `account` the plugin provides (what each call asks of the service, its method, path, query, headers and body; that the token goes to the service and nowhere else; how each answer reads: 200 with its ETag, 304, 412, 413, 422 and another refusal, a 401 of the service's own that signs this server out, a 401 or a page that is not the service's, a 5xx, no answer; the names refused before any request), the `account/check` event (at a start that restored a registered session, at sign-in, after each heartbeat the service answers, and at no other time), the heartbeat's interval (an hour by default, a day as a setting, nothing longer than a timer holds) and its empty body; and a sibling plugin in a real core that injects `account` and hears `account/check`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { ACCOUNT_CHECK, CREDENTIAL_KEY, createPlugin, type AccountHost, type AccountResult, type AccountService } from '../src/index.ts';
import { fakeCtx, fakeService, removeHomes, tmpHome, until, type FakeCtx, type FakeService } from './helpers.ts';
import { startCore, stopCores } from './core.ts';

const fastSleep = (_ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, 5);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

interface Rig {
  ctx: FakeCtx;
  svc: FakeService;
  host: AccountHost;
  account: AccountService;
}

const rigs: Rig[] = [];
const services: FakeService[] = [];

async function service(): Promise<FakeService> {
  const svc = await fakeService();
  services.push(svc);
  return svc;
}

function rig(svc: FakeService, row: Record<string, unknown> = { heartbeatMs: 0 }, home = tmpHome(), ctx = fakeCtx({ home })): Rig {
  let host!: AccountHost;
  createPlugin({ sleep: fastSleep, onHost: (h) => (host = h), serviceUrl: svc.url })(ctx, { hostVersion: '0.1.0', ...row });
  const r: Rig = { ctx, svc, host, account: ctx.provided.get('account') as AccountService };
  rigs.push(r);
  return r;
}

/** Sign in through `login`. With `registered: false` the registration is expected to get no answer, which `login` reports as a failure. */
async function signIn(r: Rig, registered = true): Promise<string> {
  const ended = r.ctx.call('login');
  await until(() => r.host.state.signin !== null);
  r.svc.approve(r.host.state.signin!.userCode);
  const end = await ended;
  if (registered) expect(end.error).toBeUndefined();
  else expect(end.error).toMatchObject({ message: expect.stringMatching(/did not answer/) });
  return (r.ctx.records.get(CREDENTIAL_KEY) as { payload: { sessionToken: string } }).payload.sessionToken;
}

afterEach(async () => {
  for (const r of rigs.splice(0)) await r.ctx.dispose();
  await stopCores();
  for (const svc of services.splice(0)) await svc.close();
  removeHomes();
  vi.restoreAllMocks();
});

describe('the service `account`', () => {
  it('is provided with the plugin, holds state, agencies and keys and nothing else, and goes with the plugin', async () => {
    const r = rig(await service());
    expect(Object.keys(r.account).sort()).toEqual(['agencies', 'keys', 'state']);
    expect(Object.keys(r.account.agencies).sort()).toEqual(['assignKeys', 'create', 'deleteSkill', 'list', 'putSkill', 'skill', 'skills']);
    expect(Object.keys(r.account.keys).sort()).toEqual(['list', 'put', 'putVault', 'remove']);
    expect(Object.isFrozen(r.account) && Object.isFrozen(r.account.agencies) && Object.isFrozen(r.account.keys)).toBe(true);
    await r.ctx.dispose();
    expect(r.ctx.provided.has('account')).toBe(false);
  });

  it('signed out: state says so, every call is signed-out, and nothing goes out', async () => {
    const r = rig(await service());
    expect(r.account.state()).toEqual({ signedIn: false });
    const results = await Promise.all([
      r.account.agencies.list(),
      r.account.agencies.create('master'),
      r.account.agencies.assignKeys('master', ['OPENAI_API_KEY']),
      r.account.agencies.skills('master', { content: true }),
      r.account.agencies.skill('master', 'notes'),
      r.account.agencies.putSkill('master', 'notes', {}),
      r.account.agencies.deleteSkill('master', 'notes'),
      r.account.keys.list(),
      r.account.keys.putVault({}),
      r.account.keys.put('OPENAI_API_KEY', {}),
      r.account.keys.remove('OPENAI_API_KEY'),
    ]);
    for (const result of results) expect(result).toEqual({ status: 'signed-out' });
    expect(r.svc.log).toEqual([]);
  });

  it('signed in: state names the account, the person and the device, never the token; each call is its method, path, query, headers and body, with the token only in Authorization', async () => {
    const r = rig(await service());
    const token = await signIn(r);
    const state = r.account.state();
    expect(state).toEqual({ signedIn: true, accountId: r.svc.accountId, identity: 'ada@github', deviceId: expect.stringMatching(/^dev_/) });
    expect(JSON.stringify(state)).not.toContain(token);
    expect(JSON.stringify(r.account)).not.toContain(token);

    const skill = { agency: 'master', skill: 'notes', kind: 'authored', baseline: null, deleted: false, files: [{ path: 'SKILL.md', sha256: 'a'.repeat(64), bytes: 3, content: 'hi\n' }] };
    const record = { name: 'OPENAI_API_KEY', alg: 'A256GCM', iv: 'aXY=', ct: 'Y3Q=', deleted: false };
    const vault = { schema: 1, wraps: [{ kind: 'passphrase', kdf: { name: 'scrypt', N: 32768, r: 8, p: 1, salt: 'c2FsdA==' }, alg: 'A256GCM', iv: 'aXY=', ct: 'Y3Q=' }] };
    const calls: [() => Promise<AccountResult>, string, string, string | undefined, string | undefined, unknown][] = [
      [() => r.account.agencies.list(), 'GET', '/v1/agencies', undefined, undefined, undefined],
      [() => r.account.agencies.list('"4.2"'), 'GET', '/v1/agencies', undefined, '"4.2"', undefined],
      [() => r.account.agencies.create('work'), 'PUT', '/v1/agencies/work', undefined, undefined, { schema: 1, agency: 'work' }],
      [() => r.account.agencies.assignKeys('work', ['OPENAI_API_KEY']), 'PUT', '/v1/agencies/work/keys', undefined, undefined, { schema: 1, agency: 'work', keys: ['OPENAI_API_KEY'] }],
      [() => r.account.agencies.skills('work'), 'GET', '/v1/agencies/work/skills', undefined, undefined, undefined],
      [() => r.account.agencies.skills('work', { content: true, etag: 7 }), 'GET', '/v1/agencies/work/skills?content=1', undefined, '"7"', undefined],
      [() => r.account.agencies.skill('master', 'notes'), 'GET', '/v1/agencies/master/skills/notes', undefined, undefined, undefined],
      [() => r.account.agencies.putSkill('master', 'notes', skill), 'PUT', '/v1/agencies/master/skills/notes', undefined, undefined, skill],
      [() => r.account.agencies.putSkill('master', 'notes', skill, 3), 'PUT', '/v1/agencies/master/skills/notes', '"3"', undefined, skill],
      [() => r.account.agencies.deleteSkill('master', 'notes'), 'DELETE', '/v1/agencies/master/skills/notes', undefined, undefined, undefined],
      [() => r.account.agencies.deleteSkill('master', 'notes', '"3"'), 'DELETE', '/v1/agencies/master/skills/notes', '"3"', undefined, undefined],
      [() => r.account.keys.list(), 'GET', '/v1/keys', undefined, undefined, undefined],
      [() => r.account.keys.list('"2"'), 'GET', '/v1/keys', undefined, '"2"', undefined],
      [() => r.account.keys.putVault(vault), 'PUT', '/v1/keys/vault', undefined, undefined, vault],
      [() => r.account.keys.putVault(vault, 2), 'PUT', '/v1/keys/vault', '"2"', undefined, vault],
      [() => r.account.keys.put('OPENAI_API_KEY', record), 'PUT', '/v1/keys/OPENAI_API_KEY', undefined, undefined, record],
      [() => r.account.keys.remove('OPENAI_API_KEY'), 'DELETE', '/v1/keys/OPENAI_API_KEY', undefined, undefined, undefined],
    ];
    for (const [call, method, url, ifMatch, ifNoneMatch, body] of calls) {
      const before = r.svc.seamRequests.length;
      expect(await call()).toEqual({ status: 'ok', etag: '"1"', body: { ok: true } });
      expect(r.svc.seamRequests.length).toBe(before + 1);
      const seen = r.svc.seamRequests.at(-1)!;
      expect({ method: seen.method, url: seen.url, ifMatch: seen.ifMatch, ifNoneMatch: seen.ifNoneMatch, body: seen.body, auth: seen.auth }).toEqual({ method, url, ifMatch, ifNoneMatch, body, auth: token });
      expect(seen.contentType).toBe(body === undefined ? undefined : 'application/json');
    }
    // The account comes from the session: nothing the seam adds names it.
    expect(JSON.stringify(r.svc.seamRequests.map((q) => q.body))).not.toContain(r.svc.accountId);
  });

  it('an account made again with the same login is another accountId under the same identity', async () => {
    const [before, after] = [rig(await service()), rig(await service())];
    await signIn(before);
    await signIn(after);
    expect(after.account.state().identity).toBe(before.account.state().identity);
    expect(after.account.state().accountId).not.toBe(before.account.state().accountId);
  });

  it('reads each answer: 200 with its ETag, 304, 412, 413, 422, another refusal, a 5xx, a 429, a page that is not the service\'s, no answer', async () => {
    const r = rig(await service());
    await signIn(r);
    const cases: [{ status: number; body?: unknown; etag?: string; contentType?: string }, AccountResult][] = [
      [{ status: 200, body: { schema: 1, revision: 4 }, etag: '"4.2"' }, { status: 'ok', etag: '"4.2"', body: { schema: 1, revision: 4 } }],
      [{ status: 201, body: { agency: 'work', revision: 5 } }, { status: 'ok', body: { agency: 'work', revision: 5 } }],
      [{ status: 304 }, { status: 'not-modified' }],
      [{ status: 412, body: { error: 'precondition_failed', current: { skill: 'notes', revision: 9 } } }, { status: 'stale', current: { skill: 'notes', revision: 9 } }],
      [{ status: 413, body: { error: 'payload_too_large', limit: 'account' } }, { status: 'too-large', limit: 'account' }],
      [{ status: 422, body: { error: 'invalid_skill', check: 'path' } }, { status: 'refused', code: 'invalid_skill', check: 'path' }],
      [{ status: 404, body: { error: 'agency_unknown' } }, { status: 'refused', code: 'agency_unknown' }],
      [{ status: 503, body: { error: 'internal' } }, { status: 'unreachable', message: expect.stringMatching(/did not answer/) }],
      [{ status: 429, body: { error: 'too_many_requests' } }, { status: 'unreachable', message: expect.stringMatching(/limiting/) }],
      [{ status: 404, body: '<html>Not found</html>', contentType: 'text/html' }, { status: 'unreachable', message: expect.stringMatching(/not the account service/) }],
      [{ status: 200, body: '<html>Portal</html>', contentType: 'text/html' }, { status: 'unreachable', message: expect.stringMatching(/not the account service/) }],
      [{ status: 401, body: '<html>Sign in to the proxy</html>', contentType: 'text/html' }, { status: 'unreachable', message: expect.stringMatching(/did not answer/) }],
    ];
    for (const [answer, result] of cases) {
      r.svc.seamAnswer = () => answer;
      expect(await r.account.agencies.list()).toEqual(result);
    }
    expect(r.host.state.state).toBe('device-registered');
    r.svc.fault = (_method, path) => (path.startsWith('/v1/agencies') ? { drop: true } : null);
    expect(await r.account.agencies.list()).toEqual({ status: 'unreachable', message: expect.stringMatching(/did not answer/) });
    expect(r.account.state().signedIn).toBe(true);
  });

  it('a 401 that is the service\'s own word signs this server out, as the heartbeat\'s does, and the next call is signed-out without a request', async () => {
    const r = rig(await service());
    await signIn(r);
    r.svc.revokeAll();
    expect(await r.account.keys.list()).toEqual({ status: 'signed-out' });
    expect(r.host.state).toMatchObject({ state: 'signed-out', lastError: { code: 'revoked' } });
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
    const asked = r.svc.log.length;
    expect(await r.account.keys.list()).toEqual({ status: 'signed-out' });
    expect(r.svc.log.length).toBe(asked);
    expect(r.account.state()).toEqual({ signedIn: false });
  });

  it('refuses before any request a name that is not the wire contract\'s or would reach another path, and an entity tag that cannot be a header', async () => {
    const r = rig(await service());
    await signIn(r);
    const asked = r.svc.log.length;
    const name = (check: string) => ({ status: 'refused', code: 'invalid_name', check });
    expect(await r.account.agencies.create('..')).toEqual(name('agency'));
    expect(await r.account.agencies.create('Work')).toEqual(name('agency'));
    expect(await r.account.agencies.skills('../plugins')).toEqual(name('agency'));
    expect(await r.account.agencies.assignKeys('a/b', [])).toEqual(name('agency'));
    expect(await r.account.agencies.skill('master', '..')).toEqual(name('skill'));
    expect(await r.account.agencies.putSkill('master', 'a/../../plugins', {})).toEqual(name('skill'));
    expect(await r.account.agencies.deleteSkill('master', 'x?y')).toEqual(name('skill'));
    // The skill registry's own rule (isSkillName), capped at 64 characters as the service caps it.
    for (const skill of ['-notes', 'notes-', 'my--notes', 'Notes', 'a'.repeat(65)]) expect(await r.account.agencies.skill('master', skill)).toEqual(name('skill'));
    for (const key of ['vault', '.', '..', 'a/b', '', 'x'.repeat(65)]) {
      expect(await r.account.keys.put(key, {})).toEqual(name('key'));
      expect(await r.account.keys.remove(key)).toEqual(name('key'));
    }
    expect(await r.account.agencies.putSkill('master', 'notes', {}, '"1"\r\nx-evil: 1')).toEqual({ status: 'refused', code: 'invalid_etag', check: 'if-match' });
    expect(await r.account.keys.list('a b')).toEqual({ status: 'refused', code: 'invalid_etag', check: 'if-none-match' });
    expect(await r.account.keys.putVault({}, -1)).toEqual({ status: 'refused', code: 'invalid_etag', check: 'if-match' });
    expect(r.svc.log.length).toBe(asked);
  });

  it('signed in but not yet registered: unreachable, with no request, until the heartbeat registers this server', async () => {
    const svc = await service();
    const r = rig(svc);
    svc.fault = (_method, path) => (path === '/v1/devices/register' ? { drop: true } : null);
    await signIn(r, false);
    expect(r.account.state()).toEqual({ signedIn: true, accountId: svc.accountId, identity: 'ada@github' });
    expect(await r.account.agencies.list()).toEqual({ status: 'unreachable', message: expect.stringMatching(/not registered/) });
    expect(svc.seamRequests).toEqual([]);
    svc.fault = null;
    await r.host.beat();
    expect(r.account.state().deviceId).toMatch(/^dev_/);
    expect((await r.account.agencies.list()).status).toBe('ok');
  });
});

describe('the event account/check', () => {
  it('fires once at sign-in, once for each heartbeat the service answers, and not for one it does not answer', async () => {
    const r = rig(await service());
    expect(r.ctx.emitted).toEqual([]);
    await signIn(r);
    expect(r.ctx.emitted).toEqual([ACCOUNT_CHECK]);
    await r.host.beat();
    expect(r.ctx.emitted).toEqual([ACCOUNT_CHECK, ACCOUNT_CHECK]);
    r.svc.fault = (_method, path) => (path.endsWith('/heartbeat') ? { drop: true } : null);
    await r.host.beat();
    expect(r.ctx.emitted).toEqual([ACCOUNT_CHECK, ACCOUNT_CHECK]);
    r.svc.fault = null;
    await r.host.beat();
    expect(r.ctx.emitted.length).toBe(3);
    // The heartbeat sends nothing about this server: no last-seen, no snapshot.
    expect(r.svc.heartbeats.length).toBeGreaterThan(0);
    for (const body of r.svc.heartbeats) expect(body).toEqual({});
  });

  it('a heartbeat that registers a server whose registration got no answer is a check too', async () => {
    const svc = await service();
    const r = rig(svc);
    svc.fault = (_method, path) => (path === '/v1/devices/register' ? { drop: true } : null);
    await signIn(r, false);
    expect(r.ctx.emitted).toEqual([]);
    svc.fault = null;
    await r.host.beat();
    expect(r.ctx.emitted).toEqual([ACCOUNT_CHECK]);
  });

  it('fires once at a start that restores a registered session (its own heartbeat is not a second one), and never while signed out', async () => {
    const svc = await service();
    const home = tmpHome();
    const first = rig(svc, { heartbeatMs: 0 }, home);
    await signIn(first);
    const record = first.ctx.records.get(CREDENTIAL_KEY)!;
    await first.ctx.dispose();

    const ctx = fakeCtx({ home });
    ctx.records.set(CREDENTIAL_KEY, record);
    const heartbeats = svc.heartbeats.length;
    const again = rig(svc, { heartbeatMs: 0 }, home, ctx);
    await until(() => again.ctx.emitted.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(again.ctx.emitted).toEqual([ACCOUNT_CHECK]);
    expect(svc.heartbeats.length).toBe(heartbeats + 1);

    const none = rig(svc, { heartbeatMs: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await none.host.beat();
    expect(none.ctx.emitted).toEqual([]);
  });

  it('a listener that throws does not break the sign-in, and the core\'s log says so', async () => {
    const r = rig(await service());
    r.ctx.emit = () => {
      throw new Error('sibling broke');
    };
    await signIn(r);
    expect(r.host.state.state).toBe('device-registered');
    expect(r.ctx.logs.some((line) => line.includes('account/check') && line.includes('sibling broke'))).toBe(true);
  });
});

describe('the heartbeat interval', () => {
  it('is an hour by default, a day as a setting, and nothing longer than a timer holds', async () => {
    const svc = await service();
    const hourly = rig(svc, {});
    expect(hourly.host.opts.config.heartbeatMs).toBe(3_600_000);
    const intervals = vi.spyOn(globalThis, 'setInterval');
    await signIn(hourly);
    expect(intervals.mock.calls.map((call) => call[1])).toContain(3_600_000);
    expect(intervals.mock.calls.map((call) => call[1]).filter((ms) => typeof ms === 'number' && ms < 3_600_000 && ms > 0)).toEqual([]);

    const daily = rig(svc, { heartbeatMs: 86_400_000 });
    expect(daily.host.opts.config.heartbeatMs).toBe(86_400_000);
    expect(daily.host.opts.misconfigured).toBeNull();

    const tooLong = rig(svc, { heartbeatMs: 2 ** 31 });
    expect(tooLong.host.opts.misconfigured).toBe('config.invalid');
  });
});

describe('in a real core', () => {
  it('a sibling plugin that injects account gets the service and hears account/check after sign-in', async () => {
    const svc = await service();
    const core = await startCore({ serviceUrl: svc.url });
    const checks: string[] = [];
    let seen: AccountService | undefined;
    await core.ctx.plugin({
      name: 'sibling',
      apply: (ctx: Context) => {
        ctx.inject(['account'], (scope: Context) => {
          seen = scope.account;
          scope.on('account/check', () => {
            checks.push(scope.account.state().deviceId ?? 'none');
          });
        });
      },
    });
    await vi.waitFor(() => expect(seen).toBeDefined());
    expect(seen!.state()).toEqual({ signedIn: false });
    const started = core.host.startSignIn();
    await until(() => core.host.state.signin !== null);
    svc.approve(core.host.state.signin!.userCode);
    await started;
    await until(() => core.host.state.state === 'device-registered');
    await vi.waitFor(() => expect(checks).toEqual([expect.stringMatching(/^dev_/)]));
    expect((await seen!.agencies.list()).status).toBe('ok');
  });
});
