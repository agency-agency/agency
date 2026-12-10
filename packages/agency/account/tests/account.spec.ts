// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/host-plugin.test.ts: "unsigned use makes no outbound request" (259-283), the device-code cases (285-403: the whole flow with a measured report, interval and slow_down, a denied request, cancel, a revoked record, an outage, a record found at start, a declared darwin device) and sign-out in mode keep (561-603: revoke at the service, delete the record, the service down).
// Changed: the request helper is a command call (`ctx.call('login')` and the other verbs; helpers.ts); `signin.start` is `login`, `/account-state/v1` and the host page are `status`; `signin.cancel` is `logout` while the sign-in is pending (the call ending only stops the wait, as tailscale's Ctrl-C does), and an approval after it is checked to sign nothing in; the case of a settings file inside the profile tree (236-247) asks `status`; the cases for the web routes, admission, the seam document and its JSON schema, the host page's text are not carried (cut); the capability case expects the two capabilities agency reports, without the restore's; the plugin list is in sync.spec.ts. New: the verbs' own answers (login's notification and end, login while signed in (answers who, flagged `alreadySignedIn`; the donor refused), status in each state, logout silent), a service that is down at login, a misconfigured host, the Config schema's defaults, and that no record but the account's own is touched. New also: a service whose rate limit refuses the device-code request. The Config's default heartbeat is an hour (`heartbeatMs: 3_600_000`).
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDshRuntimeVersion } from '@agency-agency/app-boot';
import { CREDENTIAL_KEY, SETTINGS_FILE, contractsVersion, createPlugin, Config, RowConfig, type AccountHost } from '../src/index.ts';
import { fakeCtx, fakeService, removeHomes, tmpHome, until, type Called, type FakeCtx, type FakeService } from './helpers.ts';

/** The plugin list while signed in with no plugin manager in the context: never read, nothing waiting. */
const NO_LIST = { revision: null, pending: [], failed: [], notListed: [], thirdParty: [], index: null };

const fastSleep = (sleeps: number[]) => (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    sleeps.push(ms);
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, 5);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

interface Rig {
  ctx: FakeCtx;
  svc: FakeService;
  home: string;
  host: AccountHost;
  sleeps: number[];
}

let rigs: Rig[] = [];

function rig(svc: FakeService, config: Record<string, unknown> = {}, opts: { home?: string } = {}): Rig {
  const home = opts.home ?? tmpHome();
  const ctx = fakeCtx({ home });
  const sleeps: number[] = [];
  let host!: AccountHost;
  // The service address is not a field of the row (config.ts): a test passes it to the plugin.
  const { serviceUrl = svc.url, ...row } = config as { serviceUrl?: string };
  createPlugin({ sleep: fastSleep(sleeps), onHost: (h) => (host = h), serviceUrl })(ctx, { heartbeatMs: 0, hostVersion: '0.1.0', ...row });
  const r: Rig = { ctx, svc, home, host, sleeps };
  rigs.push(r);
  return r;
}

async function service(): Promise<FakeService> {
  const svc = await fakeService();
  closers.push(() => svc.close());
  return svc;
}
const closers: (() => Promise<void>)[] = [];

/** `login` as a person runs it: the call is pending until the sign-in ends. The address it printed carries the user code. */
async function startLogin(r: Rig, signal?: AbortSignal): Promise<{ ended: Promise<Called>; url: string; userCode: string }> {
  const ended = r.ctx.call('login', {}, signal);
  await until(() => r.host.state.signin !== null);
  const url = r.host.state.signin!.verificationUriComplete;
  return { ended, url, userCode: r.host.state.signin!.userCode };
}

async function signIn(r: Rig): Promise<void> {
  const login = await startLogin(r);
  r.svc.approve(login.userCode);
  const end = await login.ended;
  expect(end.error).toBeUndefined();
}

afterEach(async () => {
  for (const r of rigs) {
    await r.ctx.dispose();
  }
  rigs = [];
  removeHomes();
  for (const close of closers.splice(0)) await close();
  vi.restoreAllMocks();
});

describe('registration', () => {
  it('registers the three account verbs on the command table, and takes them off with the plugin', async () => {
    const r = rig(await service());
    expect([...r.ctx.commandTable.keys()].sort()).toEqual(['login', 'logout', 'status']);
    expect(r.ctx.flows.has(CREDENTIAL_KEY)).toBe(true);
    await r.ctx.dispose();
    expect(r.ctx.commandTable.size).toBe(0);
    expect(r.ctx.flows.size).toBe(0);
  });

  it('each verb\'s summary names this machine as `status` and the account page do: "this server", never "this device" or "this host"', async () => {
    const r = rig(await service());
    for (const spec of r.ctx.commandTable.values()) {
      expect(spec.summary, spec.name).toMatch(/this server/);
      expect(spec.summary, spec.name).not.toMatch(/this (device|host)/);
    }
  });
});

describe('unsigned use makes no outbound request', () => {
  it('no fetch and no socket, through start, every verb that does not sign in, and a pause', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect');
    const svc = await service();
    const r = rig(svc, { heartbeatMs: 10 });
    await r.ctx.call('status');
    await r.ctx.call('logout');
    await r.ctx.call('status');
    await new Promise((res) => setTimeout(res, 300));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
    expect(svc.log).toEqual([]);
    expect(r.host.state.state).toBe('signed-out');
  });
});

describe('device-code sign-in as an authorization flow', () => {
  it('login: the address is notified, approve ends the call with device-registered, the record is committed and the device registered with a measured report', async () => {
    const r = rig(await service());
    const login = await startLogin(r);
    expect(login.url).toBe(`${r.svc.url}/device?user_code=${login.userCode}`);
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'signing-in', signin: { url: login.url } });

    r.svc.approve(login.userCode);
    const end = await login.ended;
    expect(end.error).toBeUndefined();
    // One notification, before the end, with the address and nothing else: not the token, not the code on its own.
    expect(end.notices).toEqual([{ state: 'signing-in', url: login.url }]);
    expect(end.result).toEqual({ state: 'device-registered', account: { displayName: 'Ada Fixture', identity: 'ada@github' }, service: r.svc.url, device: { alias: 'quiet-otter-41', platform: process.platform }, signin: null, lastError: null, plugins: NO_LIST, missingKeys: [] });
    const rec = r.ctx.records.get(CREDENTIAL_KEY) as { kind: string; payload: any };
    expect(rec.kind).toBe('grant');
    expect(rec.payload).toMatchObject({ schema: 'cordis-accounts/session/1', accountId: r.svc.accountId, alias: 'quiet-otter-41', deviceId: expect.stringMatching(/^dev_/) });
    const dev = [...r.svc.devices.values()][0]!;
    expect(dev.report).toMatchObject({ schema: 'device-capability/1', provenance: 'measured', platform: process.platform });
    expect(dev.report.requiresDomicile).toEqual([]);
    const reg = r.svc.log.find((l) => l.path === '/v1/devices/register')!;
    expect(reg.auth).toBe(rec.payload.sessionToken);
    // The token reaches neither an answer nor a notification.
    for (const text of [JSON.stringify(end), JSON.stringify((await r.ctx.call('status')).result)]) expect(text).not.toContain(rec.payload.sessionToken);
  });

  it('with no hostVersion in the config, the device reports the runtime version the launcher prints', async () => {
    const r = rig(await service(), { hostVersion: undefined });
    await signIn(r);
    expect([...r.svc.devices.values()][0]!.report.dshVersion).toBe(getDshRuntimeVersion());
  });

  it('login while signed in answers who is signed in, flagged alreadySignedIn, with no notice, and asks the service for nothing', async () => {
    const r = rig(await service());
    await signIn(r);
    const asked = r.svc.log.length;
    const again = await r.ctx.call('login');
    expect(again.error).toBeUndefined();
    expect(again.result).toEqual({ alreadySignedIn: true, state: 'device-registered', account: { displayName: 'Ada Fixture', identity: 'ada@github' }, service: r.svc.url, device: { alias: 'quiet-otter-41', platform: process.platform }, signin: null, lastError: null, plugins: NO_LIST, missingKeys: [] });
    expect(again.notices).toEqual([]);
    expect(r.svc.log.length).toBe(asked);
  });

  it('names the person login@github when the account has a GitHub sign-in, and by the display name when it has none or the login is not one GitHub allows', async () => {
    for (const [githubLogin, identity] of [['ada', 'ada@github'], [null, undefined], ['ada@evil.example', undefined], ['a b', undefined]] as const) {
      const svc = await fakeService({ githubLogin });
      closers.push(() => svc.close());
      const r = rig(svc);
      await signIn(r);
      const view = (await r.ctx.call('status')).result as { account: Record<string, unknown> };
      expect(view.account).toEqual({ displayName: 'Ada Fixture', ...(identity ? { identity } : {}) });
      // The record keeps it, so a restart still names the person without asking the service.
      const rec = r.ctx.records.get(CREDENTIAL_KEY) as { payload: { identity?: string } };
      expect(rec.payload.identity).toBe(identity);
    }
  });

  it('honours interval and slow_down while polling', async () => {
    const r = rig(await service());
    r.svc.slowDownOnce = true;
    const login = await startLogin(r);
    await until(() => r.sleeps.length >= 2);
    r.svc.approve(login.userCode);
    expect((await login.ended).error).toBeUndefined();
    expect(r.sleeps[0]).toBe(1000);
    expect(r.sleeps[1]).toBe(6000);
  });

  it('a denied request ends signed-out with lastError denied, commits nothing, and login fails with that message', async () => {
    const r = rig(await service());
    const login = await startLogin(r);
    r.svc.deny(login.userCode);
    const end = await login.ended;
    expect(end.error).toMatchObject({ message: 'The sign-in request was denied.' });
    expect(await r.ctx.call('status')).toMatchObject({ result: { state: 'signed-out', account: null, lastError: { code: 'denied' } } });
    expect(r.ctx.records.size).toBe(0);
  });

  it('a code that expires ends in the error state with code-expired, commits nothing', async () => {
    const svc = await service();
    let t = Date.now();
    const ctx = fakeCtx({ home: tmpHome() });
    let host!: AccountHost;
    // Held at the first poll until the clock has passed the code's lifetime (the fake service says 1800 seconds).
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    createPlugin({ sleep: () => held, now: () => new Date(t), onHost: (h) => (host = h), serviceUrl: svc.url })(ctx, { heartbeatMs: 0 });
    const ended = ctx.call('login');
    await until(() => host.state.signin !== null);
    t += 1801_000;
    release();
    const end = await ended;
    expect(end.error).toMatchObject({ message: 'The sign-in code expired before it was approved. Start again.' });
    expect(host.state).toMatchObject({ state: 'error', lastError: { code: 'code-expired' } });
    expect(ctx.records.size).toBe(0);
    await ctx.dispose();
  });

  it('the call ending (Ctrl-C) stops the wait only: the sign-in stays pending, status shows its address, and approving it later signs in', async () => {
    const r = rig(await service());
    const abort = new AbortController();
    const login = await startLogin(r, abort.signal);
    abort.abort();
    expect((await login.ended).error).toBeDefined();
    await new Promise((res) => setTimeout(res, 50));
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'signing-in', signin: { url: login.url } });
    r.svc.approve(login.userCode);
    await until(() => r.host.state.state === 'device-registered');
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(true);
  });

  it('logout while a sign-in is pending withdraws it: signed out, no error, nothing committed (the donor\'s signin.cancel)', async () => {
    const r = rig(await service());
    const abort = new AbortController();
    const login = await startLogin(r, abort.signal);
    abort.abort();
    await r.ctx.call('logout');
    await until(() => r.host.state.state === 'signed-out');
    expect(r.host.state.lastError).toBeNull();
    expect(r.ctx.records.size).toBe(0);
    // Withdrawn, not only hidden: an approval that comes after it signs nothing in.
    r.svc.approve(login.userCode);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(r.host.state.state).toBe('signed-out');
    expect(r.ctx.records.size).toBe(0);
  });

  it('a revoked device flips to signed-out with lastError revoked and the record removed', async () => {
    const r = rig(await service());
    await signIn(r);
    r.svc.revokeAll();
    await r.host.beat();
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'signed-out', account: null, lastError: { code: 'revoked' } });
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
  });

  it('the reason of a sign-out the service decides is in the same state change as the sign-out: no signed-out state without it', async () => {
    const r = rig(await service());
    await signIn(r);
    const seen: { state: string; lastError: unknown }[] = [];
    const stop = r.host.subscribe((event) => { seen.push({ state: event.state.state, lastError: event.state.lastError }); });
    r.svc.revokeAll();
    await r.host.beat();
    stop();
    const signedOut = seen.filter((state) => state.state === 'signed-out');
    expect(signedOut.length).toBeGreaterThan(0);
    for (const state of signedOut) expect(state.lastError).toMatchObject({ code: 'revoked' });
  });

  it('a service outage is state error with service-unreachable; the account stays shown', async () => {
    const r = rig(await service());
    await signIn(r);
    await r.svc.close();
    await r.host.beat();
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'error', account: { displayName: 'Ada Fixture' }, device: { alias: 'quiet-otter-41' }, lastError: { code: 'service-unreachable' } });
  });

  it('a record found at start is adopted (with a heartbeat) without a new sign-in', async () => {
    const home = tmpHome();
    const svc = await service();
    const a = rig(svc, {}, { home });
    await signIn(a);
    const record = a.ctx.records.get(CREDENTIAL_KEY)!;
    await a.ctx.dispose();
    const ctx = fakeCtx({ home });
    ctx.records.set(CREDENTIAL_KEY, record);
    let host!: AccountHost;
    createPlugin({ onHost: (h) => (host = h), serviceUrl: svc.url })(ctx, { heartbeatMs: 0 });
    await until(() => host.state.state === 'device-registered');
    expect(svc.log.filter((l) => l.path.endsWith('/heartbeat')).length).toBe(1);
    expect((await ctx.call('status')).result).toMatchObject({ state: 'device-registered', account: { displayName: 'Ada Fixture' } });
    await ctx.dispose();
  });

  it('a darwin declared device is provenance declared', async () => {
    const r = rig(await service(), { declarePlatform: 'darwin' });
    await signIn(r);
    expect((await r.ctx.call('status')).result).toMatchObject({ device: { platform: 'darwin' } });
    const dev = [...r.svc.devices.values()][0]!;
    expect(dev.report).toMatchObject({ provenance: 'declared', platform: 'darwin', unavailableOnPlatform: [] });
  });

  it('the device report holds plugins.install and device-code.signin and none of chat, web-gui, desktop.*, on either platform, measured or declared', async () => {
    for (const config of [{}, { declarePlatform: 'linux' }, { declarePlatform: 'darwin' }]) {
      const r = rig(await service(), config);
      await signIn(r);
      const dev = [...r.svc.devices.values()][0]!;
      const named = [...dev.report.capabilities, ...dev.report.requiresDomicile, ...dev.report.unavailableOnPlatform] as string[];
      expect(named.filter((c) => c === 'chat' || c === 'web-gui' || c.startsWith('desktop.'))).toEqual([]);
      expect(dev.report.capabilities).toEqual(['plugins.install', 'device-code.signin']);
    }
  });
});

describe('service unreachable', () => {
  it('the core starts, status answers, and login fails with one plain sentence', async () => {
    const svc = await service();
    const url = svc.url;
    await svc.close();
    const r = rig(svc, { serviceUrl: url });
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'signed-out' });
    const end = await r.ctx.call('login');
    expect(end.error).toMatchObject({ message: 'The account service did not answer. This host keeps working without it.' });
    expect(r.host.state).toMatchObject({ state: 'error', lastError: { code: 'service-unreachable' } });
  });

  it('a service whose rate limit refuses the device-code request (429): login fails with one plain sentence, and status says the same', async () => {
    const limited = http.createServer((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '60' });
      res.end(JSON.stringify({ error: 'too_many_requests' }));
    });
    await new Promise<void>((resolve) => limited.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => limited.close(() => resolve())));
    const r = rig(await service(), { serviceUrl: `http://127.0.0.1:${(limited.address() as net.AddressInfo).port}` });
    const end = await r.ctx.call('login');
    expect(end.error).toMatchObject({ message: 'The account service has had too many sign-in requests from this address. Try again in a minute.' });
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'error', account: null, lastError: { code: 'too-many-requests', message: 'The account service has had too many sign-in requests from this address. Try again in a minute.' } });
  });

  it.each([
    { status: 500, body: JSON.stringify({ error: 'internal' }), said: 'The account service did not answer. This host keeps working without it.', code: 'service-unreachable' },
    { status: 502, body: '<html>Bad gateway</html>', said: 'The account service did not answer. This host keeps working without it.', code: 'service-unreachable' },
    { status: 400, body: JSON.stringify({ error: 'invalid_request' }), said: 'The account service refused the sign-in: it answered 400 (invalid_request).', code: 'unknown' },
    { status: 413, body: JSON.stringify({ error: 'payload_too_large' }), said: 'The account service refused the sign-in: it answered 413 (payload_too_large).', code: 'unknown' },
    { status: 200, body: JSON.stringify({ nothing: 'useful' }), said: 'The account service answered with something this version of agency does not understand.', code: 'unknown' },
  ])('a device-code request the service answers $status: login and status both say what happened, not "could not be started" or "unexpected problem"', async ({ status, body, said, code }) => {
    const odd = http.createServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body);
    });
    await new Promise<void>((resolve) => odd.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => odd.close(() => resolve())));
    const r = rig(await service(), { serviceUrl: `http://127.0.0.1:${(odd.address() as net.AddressInfo).port}` });
    const end = await r.ctx.call('login');
    expect(end.error).toMatchObject({ message: said });
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'error', account: null, lastError: { code, message: said } });
  });

  it('a record found at start with the service down starts as the error state, still showing the account', async () => {
    const home = tmpHome();
    const svc = await service();
    const a = rig(svc, {}, { home });
    await signIn(a);
    const record = a.ctx.records.get(CREDENTIAL_KEY)!;
    await a.ctx.dispose();
    await svc.close();
    const ctx = fakeCtx({ home });
    ctx.records.set(CREDENTIAL_KEY, record);
    let host!: AccountHost;
    createPlugin({ onHost: (h) => (host = h), serviceUrl: svc.url })(ctx, { heartbeatMs: 0 });
    await until(() => host.state.state === 'error');
    expect((await ctx.call('status')).result).toMatchObject({ state: 'error', account: { displayName: 'Ada Fixture' }, lastError: { code: 'service-unreachable' } });
    await ctx.dispose();
  });
});

describe('logout', () => {
  it('revokes the device at the service, deletes the record, and answers nothing', async () => {
    const r = rig(await service());
    await signIn(r);
    const res = await r.ctx.call('logout');
    expect(res).toMatchObject({ result: undefined, error: undefined, notices: [] });
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
    expect([...r.svc.devices.values()][0]!.revoked).toBe(true);
    expect(r.svc.log.some((l) => /\/revoke$/.test(l.path))).toBe(true);
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'signed-out', lastError: null });
  });

  it('still succeeds locally when the service is down', async () => {
    const r = rig(await service());
    await signIn(r);
    await r.svc.close();
    const res = await r.ctx.call('logout');
    expect(res.error).toBeUndefined();
    // The credential is forgotten all the same, and the answer says the service did not hear of it.
    expect(res.result).toEqual({ serviceRevoked: false });
    expect(r.ctx.records.size).toBe(0);
    expect(r.host.state.state).toBe('signed-out');
  });

  it('signed out already answers alreadySignedOut and asks the service for nothing', async () => {
    const svc = await service();
    const r = rig(svc);
    const res = await r.ctx.call('logout');
    expect(res).toMatchObject({ result: { alreadySignedOut: true }, error: undefined });
    expect(svc.log).toEqual([]);
  });

  it('while a sign-in is pending withdraws it, answers nothing (no server was on the account), and the login call ends with one plain sentence', async () => {
    const r = rig(await service());
    const login = await startLogin(r);
    const out = await r.ctx.call('logout');
    expect(out).toMatchObject({ result: undefined, error: undefined });
    const end = await login.ended;
    expect(end.error).toMatchObject({ message: 'The sign-in was withdrawn.' });
    expect(r.host.state.state).toBe('signed-out');
  });
});

describe('status', () => {
  it('answers each state with the names the client prints, and never a token, a user code or an id', async () => {
    const r = rig(await service());
    expect((await r.ctx.call('status')).result).toEqual({ state: 'signed-out', account: null, service: r.svc.url, device: null, signin: null, lastError: null, plugins: null, missingKeys: [] });
    const login = await startLogin(r);
    expect((await r.ctx.call('status')).result).toEqual({ state: 'signing-in', account: null, service: r.svc.url, device: null, signin: { url: login.url }, lastError: null, plugins: null, missingKeys: [] });
    r.svc.approve(login.userCode);
    await login.ended;
    const view = (await r.ctx.call('status')).result;
    expect(view).toEqual({ state: 'device-registered', account: { displayName: 'Ada Fixture', identity: 'ada@github' }, service: r.svc.url, device: { alias: 'quiet-otter-41', platform: process.platform }, signin: null, lastError: null, plugins: NO_LIST, missingKeys: [] });
    const rec = r.ctx.records.get(CREDENTIAL_KEY) as { payload: any };
    expect(JSON.stringify(view)).not.toContain(rec.payload.sessionToken);
    expect(JSON.stringify(view)).not.toContain(r.svc.accountId);
  });
});

describe('API keys are never read', () => {
  it('only the account session record is touched, with other records in the store, through sign-in, status and sign-out', async () => {
    const r = rig(await service());
    r.ctx.records.set('llm-pi-ai/openai', { kind: 'api-key', key: 'sk-never-read' });
    await signIn(r);
    await r.ctx.call('status');
    await r.ctx.call('logout');
    expect([...r.ctx.touched]).toEqual([CREDENTIAL_KEY]);
    expect(r.ctx.records.get('llm-pi-ai/openai')).toEqual({ kind: 'api-key', key: 'sk-never-read' });
    // Nor does any request to the service carry it.
    expect(JSON.stringify(r.svc.log)).not.toContain('sk-never-read');
  });

  it('no source file of the plugin resolves a credential reference or reads an api-key record', () => {
    const dir = path.join(import.meta.dirname, '..', 'src');
    for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text, file).not.toMatch(/resolveCredentialRef|credentialRef\(|\.resolve\(ref|listRecords|describeRecord\(/);
      if (file !== 'seams.ts') expect(text, file).not.toContain("'api-key'");
    }
  });
});

describe('configuration', () => {
  it('a bad row config leaves the host in the error state with host-misconfigured, and login refuses', async () => {
    const r = rig(await service(), { heartbeatMs: -5 });
    expect((await r.ctx.call('status')).result).toEqual({ state: 'error', account: null, service: 'https://account.agency.agency', device: null, signin: null, lastError: { code: 'host-misconfigured', message: 'The accounts plugin is misconfigured on this host.' }, plugins: null, missingKeys: [] });
    expect((await r.ctx.call('login')).error).toMatchObject({ message: 'The accounts plugin is misconfigured on this host.' });
    expect(r.ctx.flows.size).toBe(0);
    expect(r.svc.log).toEqual([]);
  });

  it('a misconfigured plugin says why in the core\'s log, once: the row field it refuses, or the settings file', async () => {
    const svc = await service();
    const ctx = fakeCtx({ home: tmpHome() });
    createPlugin({})(ctx, { serviceUrl: svc.url, heartbeatMs: 0 });
    expect(ctx.logs).toEqual([expect.stringMatching(/^cordis-accounts: the row's config is refused \(serviceUrl: .+\); the service address is set in .+\/cordis-accounts\.settings\.json$/)]);
    await ctx.dispose();
    const home = tmpHome();
    fs.writeFileSync(path.join(home, SETTINGS_FILE), '{"serviceUrl": "ftp://nope"}');
    const b = rig(svc, {}, { home });
    expect(b.ctx.logs).toEqual([`cordis-accounts: ${path.join(home, SETTINGS_FILE)} is refused: it must be {"serviceUrl": "<an http or https address>"}`]);
    expect(svc.log).toEqual([]);
  });

  it('the settings file at the home root overrides the service address, and a broken one is a misconfiguration', async () => {
    const svc = await service();
    const home = tmpHome();
    fs.writeFileSync(path.join(home, SETTINGS_FILE), JSON.stringify({ serviceUrl: `${svc.url}/` }));
    const a = rig(svc, { serviceUrl: 'http://127.0.0.1:9' }, { home });
    expect(a.host.opts.config.serviceUrl).toBe(svc.url);
    await signIn(a);
    expect(svc.log.some((l) => l.path === '/v1/devices/register')).toBe(true);
    fs.writeFileSync(path.join(home, SETTINGS_FILE), '{"serviceUrl": 1}');
    const b = rig(svc, {}, { home });
    expect((await b.ctx.call('status')).result).toMatchObject({ state: 'error', lastError: { code: 'host-misconfigured' } });
  });

  it('a settings file that resolves inside the profile tree is refused: status answers host-misconfigured and no sign-in flow is registered', async () => {
    const home = tmpHome();
    fs.mkdirSync(path.join(home, 'profiles', 'default'), { recursive: true });
    fs.writeFileSync(path.join(home, 'profiles', 'default', 'settings.json'), '{}');
    fs.symlinkSync(path.join(home, 'profiles', 'default', 'settings.json'), path.join(home, SETTINGS_FILE));
    const r = rig(await service(), {}, { home });
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'error', lastError: { code: 'host-misconfigured' } });
    expect(r.ctx.flows.size).toBe(0);
  });

  it('the home is the core home: AGENCY_HOME when the context has no profile and no agencyHome is configured', async () => {
    const svc = await service();
    const home = tmpHome();
    fs.writeFileSync(path.join(home, SETTINGS_FILE), JSON.stringify({ serviceUrl: svc.url }));
    vi.stubEnv('AGENCY_HOME', home);
    const ctx = fakeCtx({ home: '/nonexistent' });
    (ctx as { get: FakeCtx['get'] }).get = () => undefined;
    let host!: AccountHost;
    createPlugin({ onHost: (h) => (host = h), serviceUrl: 'http://127.0.0.1:9' })(ctx, { heartbeatMs: 0 });
    expect(host.opts.config.serviceUrl).toBe(svc.url);
    await ctx.dispose();
  });

  it('Config, the schema the Loader reads, has the same fields and defaults as the zod config the plugin parses a row with', () => {
    const fromSchema = Config({});
    expect(fromSchema).toEqual({ clientId: 'cordis-host', heartbeatMs: 3_600_000, requestTimeoutMs: 10_000 });
    expect(RowConfig.parse(fromSchema)).toEqual(RowConfig.parse({}));
    expect(Object.keys(Config.dict!).sort()).toEqual(Object.keys(RowConfig.shape).sort());
  });

  it('with no settings file and nothing passed, the service address is the hosted service', () => {
    const ctx = fakeCtx({ home: tmpHome() });
    let host!: AccountHost;
    createPlugin({ onHost: (h) => (host = h) })(ctx, { heartbeatMs: 0 });
    expect(host.opts.misconfigured).toBeNull();
    expect(host.opts.config.serviceUrl).toBe('https://account.agency.agency');
  });
});

describe('the contracts version', () => {
  // The client's copy of the contracts (src/contracts-*.ts) and the service's (services/accounts/packages/contracts) speak one wire format, named by one version.
  const service = path.join(import.meta.dirname, '..', '..', '..', '..', 'services', 'accounts');
  it('is frozen, and is the service\'s: its contracts source and its generated CONTRACTS.md name the same one', () => {
    expect(contractsVersion).toBe('2026-12-02.1');
    expect(fs.readFileSync(path.join(service, 'packages', 'contracts', 'src', 'index.ts'), 'utf8')).toMatch(new RegExp(`^export const CONTRACTS_VERSION = '${contractsVersion.replace(/\./g, '\\.')}';$`, 'm'));
    expect(fs.readFileSync(path.join(service, 'docs', 'CONTRACTS.md'), 'utf8')).toContain(`(CONTRACTS_VERSION \`${contractsVersion}\`)`);
  });
});
