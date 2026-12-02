// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/host-plugin.test.ts (a rig of the plugin over a fake ctx and the fake service, signed in through the device-code flow; a record found at start; the revoked device; the service outage).
// Changed: new file. The plugin list of the account against the fake service, which answers the wire contract (`GET` and `PUT /v1/plugins`, If-Match, 412, 422), and the fake plugin manager: what this server lists (registry and pinned Git installs; never a built-in or a folder), the merge at sign-in and at start, each change written with If-Match and written again onto the list a 412 answers, an update with hot reload written once (the account never loses the plugin), an entry the service refuses, a list over the account's limits (413: what this server adds stays off it, in plain words, until the next change made here), an entry carrying credentials never sent, a removal made while a write is on its way and lost with the core, a removal the list as last read already lacks while another server put the plugin back, an update made as the core starts (not read half done), a removal made while the start's merge installs (sent, not undone), the removal of a plugin on the account that this server no longer lists, a plugin of the account that does not install here or does not start, the replace at sign-in when the account's copy does not start or this server's does not come back, the service unreachable or failing, a device registration that got no answer made at the next heartbeat, nothing while signed out, sign-out (the service first, the plugins kept), a credential the service refuses as removed or lapsed, a 401 that is not the service's own word (the credential kept), a session record with a field this build cannot read, and the host name sent with the device-code request.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CREDENTIAL_KEY, createPlugin, type AccountHost } from '../src/index.ts';
import type { PluginEntry } from '../src/contracts-plugins.ts';
import type { SettingsSeam } from '../src/keys.ts';
import type { CredentialRecord } from '../src/seams.ts';
import { carriesCredentials, entryOf, localChanges, localList } from '../src/sync.ts';
import { fakeCtx, fakePluginManager, fakeRepo, fakeService, indexDocument, serveJson, removeHomes, tmpHome, until, type FakeCtx, type FakePluginManager, type FakeRepo, type FakeService } from './helpers.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const REPO = 'git+https://example.com/o/g.git';

const entry = (name: string, spec = '^1.0.0', enabled = true, location: string | null = null): PluginEntry => ({ name, spec, source: 'registry', location, enabled });
const names = (list: { plugins: PluginEntry[] }) => list.plugins.map((p) => p.name);

interface Rig {
  ctx: FakeCtx;
  svc: FakeService;
  pm: FakePluginManager;
  host: AccountHost;
}

const rigs: Rig[] = [];
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const r of rigs.splice(0)) await r.ctx.dispose();
  removeHomes();
  for (const close of closers.splice(0)) await close();
});

async function service(): Promise<FakeService> {
  const svc = await fakeService();
  closers.push(() => svc.close());
  return svc;
}

const fastSleep = (_ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, 5);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

function rig(svc: FakeService, pm: FakePluginManager, opts: { repo?: FakeRepo; record?: CredentialRecord; hostname?: string; settings?: SettingsSeam; requestTimeoutMs?: number } = {}): Rig {
  const ctx = fakeCtx({ home: tmpHome(), pluginManager: pm, ...(opts.settings ? { settings: opts.settings } : {}) });
  if (opts.record) ctx.records.set(CREDENTIAL_KEY, opts.record);
  let host!: AccountHost;
  createPlugin({ repo: opts.repo ?? fakeRepo(pm), sleep: fastSleep, onHost: (h) => (host = h), serviceUrl: svc.url, ...(opts.hostname ? { hostname: opts.hostname } : {}) })(ctx, { heartbeatMs: 0, hostVersion: '0.1.0', ...(opts.requestTimeoutMs ? { requestTimeoutMs: opts.requestTimeoutMs } : {}) });
  const r = { ctx, svc, pm, host };
  rigs.push(r);
  return r;
}

/** Every queued step of the sync done, after what the call that started them left in flight. */
async function settled(r: Rig): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await r.host.sync.settled();
}

async function signIn(r: Rig): Promise<void> {
  const ended = r.ctx.call('login');
  await until(() => r.host.state.signin !== null);
  r.svc.approve(r.host.state.signin!.userCode);
  expect((await ended).error).toBeUndefined();
  await settled(r);
}

/** A record of a signed-in server, made by signing in once against the service with an empty plugin manager. */
async function signedRecord(svc: FakeService): Promise<CredentialRecord> {
  const first = rig(svc, fakePluginManager());
  await signIn(first);
  const record = first.ctx.records.get(CREDENTIAL_KEY)!;
  await first.ctx.dispose();
  rigs.splice(rigs.indexOf(first), 1);
  return record;
}

describe('the local list', () => {
  it('lists registry installs and Git installs pinned to a commit, never a built-in bundle, an official one or a folder, and says why it leaves the others off', () => {
    const local = localList(
      [
        { name: 'agency-base', installed: false, enabled: true, official: false, availability: 'installation' },
        { name: 'official-one', installed: true, enabled: true, official: true, availability: 'profile', source: 'official-one@^1.0.0' },
        { name: 'folder-one', installed: true, enabled: true, official: false, availability: 'profile', source: 'link:/srv/folder-one' },
        { name: '@x/reg', installed: true, enabled: false, official: false, availability: 'profile', source: '@x/reg@^1.2.0' },
        { name: 'other-reg', installed: true, enabled: true, official: false, availability: 'profile', source: 'other-reg@2.0.0' },
        { name: 'gitty', installed: true, enabled: true, official: false, availability: 'profile', source: `${REPO}#${SHA}` },
        { name: 'branchy', installed: true, enabled: true, official: false, availability: 'profile', source: 'github:o/branchy#main' },
        { name: 'pathy', installed: true, enabled: true, official: false, availability: 'profile', source: `${REPO}#${SHA}&path:/packages/pathy` },
        { name: 'aliased', installed: true, enabled: true, official: false, availability: 'profile', source: 'aliased@npm:real@1.0.0' },
        { name: 'tarred', installed: true, enabled: true, official: false, availability: 'profile', source: 'https://example.com/tarred-1.0.0.tgz' },
      ],
      (name) => (name === 'other-reg' ? 'https://npm.example.com/' : undefined),
    );
    expect([...local.entries.values()]).toEqual([
      { name: '@x/reg', spec: '^1.2.0', source: 'registry', location: null, enabled: false },
      { name: 'other-reg', spec: '2.0.0', source: 'registry', location: 'https://npm.example.com/', enabled: true },
      { name: 'gitty', spec: SHA, source: 'git', location: REPO, enabled: true },
    ]);
    expect(Object.fromEntries(local.notListed)).toEqual({ branchy: 'git-not-pinned', pathy: 'git-path', aliased: 'alias', tarred: 'tarball' });
    expect([...local.present].sort()).toEqual(['@x/reg', 'agency-base', 'aliased', 'branchy', 'folder-one', 'gitty', 'official-one', 'other-reg', 'pathy', 'tarred']);
  });
});

describe('credentials never leave this server', () => {
  it('a location or spec with a password, an http(s) user or a query string carries credentials; an ssh user alone does not', () => {
    expect(carriesCredentials('git+https://user:secret@example.com/o/r.git')).toBe(true);
    expect(carriesCredentials('https://token@example.com/o/r.git')).toBe(true);
    expect(carriesCredentials('git+https://example.com/o/r.git?access_token=abc')).toBe(true);
    expect(carriesCredentials('https://npm.example.com/?_authToken=abc')).toBe(true);
    expect(carriesCredentials('user:secret@example.com:o/r.git')).toBe(true);
    expect(carriesCredentials('git+ssh://git@example.com/o/r.git')).toBe(false);
    expect(carriesCredentials('git@example.com:o/r.git')).toBe(false);
    expect(carriesCredentials('https://npm.example.com/')).toBe(false);
    expect(entryOf('gitty', `git+https://example.com/o/r.git?access_token=abc#${SHA}`, true, undefined)).toBe('credentials');
    expect(entryOf('reg', 'reg@^1.0.0', true, 'https://user:secret@npm.example.com/')).toBe('credentials');
  });

  it('a plugin installed from an address with a token is never sent, and status says it is not listed and why', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    pm.add({ name: 'tokened', source: `git+https://example.com/o/t.git?access_token=abc#${SHA}` });
    pm.add({ name: 'plain', source: 'plain@^1.0.0' });
    const r = rig(svc, pm);
    await signIn(r);
    expect(svc.puts.length).toBe(1);
    expect(JSON.stringify(svc.puts)).not.toContain('access_token');
    expect(names(svc.plugins)).toEqual(['plain']);
    expect(r.host.state.plugins?.notListed).toEqual([{ name: 'tokened', reason: 'credentials' }]);
  });
});

describe('the merge', () => {
  it('at sign-in: installs what the account lists and this server lacks with its on/off state, takes the account\'s on/off state and spec for a plugin on both sides, adds this server\'s own, and writes the list once with If-Match', async () => {
    const svc = await service();
    svc.plugins = {
      revision: 3,
      plugins: [
        entry('a-plugin', '^1.0.0', false),
        { name: 'g-plugin', spec: SHA, source: 'git', location: REPO, enabled: true },
        entry('c-plugin', '^1.0.0', true),
        entry('d-plugin', '^2.0.0', true),
        entry('f-plugin'),
      ],
    };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    pm.add({ name: 'agency-base', availability: 'installation' });
    pm.add({ name: 'b-plugin', source: 'b-plugin@^1.0.0' });
    pm.add({ name: 'c-plugin', source: 'c-plugin@^1.0.0', enabled: false });
    pm.add({ name: 'd-plugin', source: 'd-plugin@^1.0.0' });
    pm.add({ name: 'f-plugin', source: 'link:/srv/f-plugin' });
    const r = rig(svc, pm);
    await signIn(r);
    expect(pm.installs.map((i) => [i.spec, i.options])).toEqual([
      ['a-plugin@^1.0.0', { enabled: false }],
      [`${REPO}#${SHA}`, { enabled: true, expected: { name: 'g-plugin', version: '1.0.0' } }],
      ['d-plugin@^2.0.0', { enabled: true }],
      ['d-plugin@^2.0.0', { enabled: true }],
    ]);
    expect(pm.calls).toContain('setBundleEnabled c-plugin true');
    expect(pm.calls).toContain('removeBundle d-plugin');
    expect(pm.calls.some((c) => c.includes('f-plugin'))).toBe(false);
    expect(pm.bundles.get('a-plugin')?.enabled).toBe(false);
    expect(svc.puts.map((p) => [p.ifMatch, p.status])).toEqual([['"3"', 200]]);
    expect(svc.plugins).toEqual({
      revision: 4,
      plugins: [
        entry('a-plugin', '^1.0.0', false),
        { name: 'g-plugin', spec: SHA, source: 'git', location: REPO, enabled: true },
        entry('c-plugin', '^1.0.0', true),
        entry('d-plugin', '^2.0.0', true),
        entry('f-plugin'),
        entry('b-plugin'),
      ],
    });
    expect(r.host.state.plugins).toMatchObject({ revision: 4, pending: [], failed: [], notListed: [] });
  });

  it('at start: installs what the account lists and this server lacks, keeps this server\'s on/off state for a plugin on both sides, and adds this server\'s own', async () => {
    const svc = await service();
    const record = await signedRecord(svc);
    svc.plugins = { revision: 5, plugins: [entry('a-plugin'), entry('c-plugin', '^1.0.0', true)] };
    const pm = fakePluginManager();
    pm.add({ name: 'c-plugin', source: 'c-plugin@^1.0.0', enabled: false });
    pm.add({ name: 'b-plugin', source: 'b-plugin@^1.0.0' });
    const r = rig(svc, pm, { record });
    await until(() => r.host.state.plugins?.revision === 6);
    expect(pm.calls).toEqual(['installBundle a-plugin@^1.0.0']);
    expect(svc.plugins.plugins).toEqual([entry('a-plugin'), entry('c-plugin', '^1.0.0', false), entry('b-plugin')]);
  });
});

describe('a change while signed in', () => {
  it('each install, switch and removal writes the list with If-Match on the last revision; the registry is the one installed from, null for the default', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    pm.configured = { registry: 'https://registry.npmjs.org/', fallbackRegistries: ['https://registry.npmmirror.com/'] };
    const r = rig(svc, pm);
    await signIn(r);
    expect(svc.puts).toEqual([]);
    await pm.installBundle('e-plugin@^1.2.0', { registry: 'https://npm.example.com/' });
    await settled(r);
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(r);
    await pm.setBundleEnabled('e-plugin', false);
    await settled(r);
    await pm.removeBundle('h-plugin');
    await settled(r);
    expect(svc.puts.map((p) => [p.ifMatch, p.status])).toEqual([['"0"', 200], ['"1"', 200], ['"2"', 200], ['"3"', 200]]);
    expect(svc.puts[1]!.body).toEqual({ plugins: [entry('e-plugin', '^1.2.0', true, 'https://npm.example.com/'), entry('h-plugin')] });
    expect(svc.plugins).toEqual({ revision: 4, plugins: [entry('e-plugin', '^1.2.0', false, 'https://npm.example.com/')] });
  });

  it('an update with hot reload (the old version removed, then the new one installed) is one write of the new version where the old stood: the account never loses the plugin', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    await pm.installBundle('e-plugin@^1.0.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(r);
    const before = svc.puts.length;
    pm.installDelayMs = 20;
    await pm.update('e-plugin', 'e-plugin@^2.0.0');
    await settled(r);
    expect(svc.puts.slice(before).map((p) => (p.body as { plugins: PluginEntry[] }).plugins)).toEqual([[entry('e-plugin', '^2.0.0'), entry('h-plugin')]]);
  });

  it('a 412 answers the current list: this server\'s change is written onto it and sent again, never over it', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    svc.beforePut = () => (svc.plugins = { revision: svc.plugins.revision + 1, plugins: [entry('z-plugin')] });
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(r);
    expect(svc.puts.map((p) => [p.ifMatch, p.status])).toEqual([['"0"', 412], ['"1"', 200]]);
    expect(svc.plugins).toEqual({ revision: 2, plugins: [entry('z-plugin'), entry('e-plugin', '^1.2.0')] });
    expect(r.host.state.plugins).toMatchObject({ revision: 2, pending: [] });
  });

  it('an entry the service refuses (422) stays off the list, status says so, and the next change is sent without it', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    svc.refuse.add('e-plugin');
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(r);
    expect(r.host.state.plugins?.notListed).toEqual([{ name: 'e-plugin', reason: 'refused: refused-by-test' }]);
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(r);
    expect(svc.puts.map((p) => p.status)).toEqual([422, 200]);
    expect(svc.plugins.plugins).toEqual([entry('h-plugin')]);
  });
});

describe('a list over the account\'s limits (413)', () => {
  it('the plugin that would take the list over 1000 entries stays off it and status says why in plain words; the heartbeat does not send the list again, and the next change made here (a removal that makes room) sends it', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: Array.from({ length: 999 }, (_, i) => entry(`p-${i}`)) };
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    expect(svc.puts.length).toBe(0);
    await pm.installBundle('x-plugin@^1.0.0');
    await settled(r);
    expect(svc.plugins.plugins.length).toBe(1000);
    await pm.installBundle('y-plugin@^1.0.0');
    await settled(r);
    expect(svc.puts.map((p) => p.status)).toEqual([200, 413]);
    expect(r.host.state).toMatchObject({ state: 'device-registered', lastError: null, plugins: { pending: [], notListed: [{ name: 'y-plugin', reason: 'refused: the account keeps at most 1000 plugins' }] } });
    await r.host.beat();
    await r.host.beat();
    await settled(r);
    expect(svc.puts.length).toBe(2);
    expect(pm.bundles.has('y-plugin')).toBe(true);
    await pm.removeBundle('p-3');
    await settled(r);
    expect(svc.puts.map((p) => p.status)).toEqual([200, 413, 200]);
    expect(names(svc.plugins)).toContain('y-plugin');
    expect(names(svc.plugins)).not.toContain('p-3');
    expect(r.host.state.plugins).toMatchObject({ pending: [], notListed: [] });
  });

  it('a list over 256 KB: the plugin that takes it over stays off it, with the limit in plain words', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    await pm.installBundle('big-plugin@^1.0.0', { registry: `https://npm.example.com/${'a'.repeat(300 * 1024)}/` });
    await settled(r);
    expect(svc.puts.map((p) => p.status)).toEqual([413]);
    expect(r.host.state).toMatchObject({ state: 'device-registered', lastError: null, plugins: { pending: [], notListed: [{ name: 'big-plugin', reason: 'refused: the account keeps a list of at most 256 KB' }] } });
  });

  it('at sign-in, this server\'s own plugins that would take the list over the limit stay off it, and the account\'s are installed', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: Array.from({ length: 999 }, (_, i) => entry(`p-${i}`)) };
    const pm = fakePluginManager();
    pm.add({ name: 'mine-1', source: 'mine-1@^1.0.0' });
    pm.add({ name: 'mine-2', source: 'mine-2@^1.0.0' });
    const r = rig(svc, pm);
    await signIn(r);
    expect(svc.puts.map((p) => p.status)).toEqual([413]);
    expect(svc.plugins.revision).toBe(1);
    expect(pm.bundles.has('p-998')).toBe(true);
    expect(r.host.state).toMatchObject({ state: 'device-registered', lastError: null, plugins: { revision: 1, pending: [], notListed: [{ name: 'mine-1', reason: 'refused: the account keeps at most 1000 plugins' }, { name: 'mine-2', reason: 'refused: the account keeps at most 1000 plugins' }] } });
    await r.host.beat();
    await settled(r);
    expect(svc.puts.length).toBe(1);
  });
});

describe('failures', () => {
  it('a plugin of the account that does not install is reported in status and the log, does not stop the others, and stays on the account', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [entry('x-plugin'), entry('y-plugin')] };
    const pm = fakePluginManager();
    pm.failInstall.add('x-plugin');
    const r = rig(svc, pm);
    await signIn(r);
    expect(pm.bundles.has('y-plugin')).toBe(true);
    expect(pm.bundles.has('x-plugin')).toBe(false);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'x-plugin', reason: 'did not install: network' }]);
    expect(r.ctx.logs.some((line) => line.includes('x-plugin') && line.includes('network'))).toBe(true);
    expect(names(svc.plugins)).toEqual(['x-plugin', 'y-plugin']);
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(r);
    expect(names(svc.plugins)).toEqual(['x-plugin', 'y-plugin', 'h-plugin']);
  });

  it('at sign-in, the account\'s copy that installs but does not start is taken out again and this server\'s own copy comes back, as the plugin manager\'s update does', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [entry('d-plugin', '^2.0.0')] };
    const pm = fakePluginManager();
    pm.add({ name: 'd-plugin', source: 'd-plugin@^1.0.0' });
    pm.failStart.add('d-plugin@^2.0.0');
    const r = rig(svc, pm);
    await signIn(r);
    expect(pm.bundles.get('d-plugin')).toMatchObject({ installed: true, source: 'd-plugin@^1.0.0' });
    expect(pm.calls).toEqual(['installBundle d-plugin@^2.0.0', 'removeBundle d-plugin', 'installBundle d-plugin@^2.0.0', 'removeBundle d-plugin', 'installBundle d-plugin@^1.0.0']);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'd-plugin', reason: 'did not replace this server\'s copy: operation-error' }]);
    expect(svc.plugins.plugins).toEqual([entry('d-plugin', '^2.0.0')]);
  });

  it('at sign-in, when neither the account\'s copy nor this server\'s comes back, status says both, and the account keeps its entry', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [entry('d-plugin', '^2.0.0')] };
    const pm = fakePluginManager();
    pm.add({ name: 'd-plugin', source: 'd-plugin@^1.0.0' });
    pm.failInstall.add('d-plugin@^2.0.0');
    pm.failInstall.add('d-plugin@^1.0.0');
    const r = rig(svc, pm);
    await signIn(r);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'd-plugin', reason: 'did not replace this server\'s copy: network; this server\'s copy did not come back: network' }]);
    expect(svc.plugins.plugins).toEqual([entry('d-plugin', '^2.0.0')]);
  });

  it('a plugin of the account that installs but does not start is said so; it stays installed, as a person\'s own install would, and on the account', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [entry('s-plugin')] };
    const pm = fakePluginManager();
    pm.failStart.add('s-plugin');
    const r = rig(svc, pm);
    await signIn(r);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 's-plugin', reason: 'did not start: operation-error' }]);
    expect(pm.bundles.has('s-plugin')).toBe(true);
    await r.host.beat();
    await settled(r);
    expect(pm.calls).toEqual(['installBundle s-plugin@^1.0.0']);
    expect(svc.plugins.plugins).toEqual([entry('s-plugin')]);
  });

  it('with the service unreachable the core works as signed out: the change waits, and the heartbeat sends it once the service answers', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    svc.pluginsDown = true;
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(r);
    expect(pm.bundles.has('e-plugin')).toBe(true);
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'error', account: { displayName: 'Ada Fixture' }, lastError: { code: 'service-unreachable' }, plugins: { pending: ['e-plugin'] } });
    svc.pluginsDown = false;
    await r.host.beat();
    await settled(r);
    expect(svc.plugins.plugins).toEqual([entry('e-plugin', '^1.2.0')]);
    expect(r.host.state).toMatchObject({ state: 'device-registered', lastError: null, plugins: { pending: [] } });
  });

  it('a 5xx is the service unreachable too, and the merge at sign-in waits for the heartbeat', async () => {
    const svc = await service();
    svc.pluginsStatus = 503;
    svc.plugins = { revision: 1, plugins: [entry('a-plugin')] };
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    expect(r.host.state).toMatchObject({ state: 'error', lastError: { code: 'service-unreachable' }, plugins: { revision: null } });
    expect(pm.installs).toEqual([]);
    svc.pluginsStatus = null;
    await r.host.beat();
    await settled(r);
    expect(pm.bundles.has('a-plugin')).toBe(true);
    expect(r.host.state.plugins?.revision).toBe(1);
  });

  it('a sign-in whose device registration got no answer registers this server at the next heartbeat the service answers', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [entry('a-plugin')] };
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    svc.fault = (_method, path) => (path === '/v1/devices/register' ? { status: 503, body: '{"error":"internal"}', contentType: 'application/json' } : null);
    const ended = r.ctx.call('login');
    await until(() => r.host.state.signin !== null);
    svc.approve(r.host.state.signin!.userCode);
    await ended;
    await settled(r);
    expect(r.host.state).toMatchObject({ state: 'error', account: { id: svc.accountId }, device: null, lastError: { code: 'service-unreachable' } });
    svc.fault = null;
    await r.host.beat();
    await settled(r);
    expect(r.host.state).toMatchObject({ state: 'device-registered', lastError: null });
    expect(svc.devices.size).toBe(1);
    expect((r.ctx.records.get(CREDENTIAL_KEY) as { payload: { deviceId: string | null } }).payload.deviceId).toBe([...svc.devices.keys()][0]);
    expect(pm.bundles.has('a-plugin')).toBe(true);
  });

  it('a start whose record has no device registers this server before it reads the list, and applies the list at once', async () => {
    const svc = await service();
    // A sign-in whose registration got no answer leaves a record with no device.
    svc.fault = (_method, path) => (path === '/v1/devices/register' ? { status: 503, body: '{"error":"internal"}', contentType: 'application/json' } : null);
    const first = rig(svc, fakePluginManager());
    const ended = first.ctx.call('login');
    await until(() => first.host.state.signin !== null);
    svc.approve(first.host.state.signin!.userCode);
    await ended;
    await settled(first);
    const record = first.ctx.records.get(CREDENTIAL_KEY)!;
    expect((record as { payload: { deviceId: string | null } }).payload.deviceId).toBeNull();
    await first.ctx.dispose();
    rigs.splice(rigs.indexOf(first), 1);
    svc.fault = null;
    svc.plugins = { revision: 1, plugins: [entry('a-plugin')] };
    svc.log.length = 0;
    const pm = fakePluginManager();
    const r = rig(svc, pm, { record });
    await until(() => pm.bundles.has('a-plugin'));
    await settled(r);
    expect(r.host.state).toMatchObject({ state: 'device-registered', lastError: null });
    const asked = svc.log.map((call) => `${call.method} ${call.path}`);
    expect(asked.indexOf('POST /v1/devices/register')).toBeGreaterThanOrEqual(0);
    expect(asked.indexOf('POST /v1/devices/register')).toBeLessThan(asked.indexOf('GET /v1/plugins'));
  });

  it('signed out, nothing syncs: a change asks the service for nothing', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(r);
    expect(svc.log).toEqual([]);
    expect(r.host.state.plugins).toBeNull();
  });
});

describe('an entry of the account is taken off only by a removal', () => {
  const synced = (r: Rig) => (r.ctx.records.get(CREDENTIAL_KEY) as { payload: { synced?: string[] } }).payload.synced;

  it('a name that leaves this server\'s list but is still here is unchanged; only a name the plugin manager no longer has is a removal', () => {
    const one = entry('one');
    const before = new Map([['one', one], ['two', entry('two')]]);
    const after = new Map<string, PluginEntry>();
    expect([...localChanges(before, after, new Set(['one']))]).toEqual([['two', null]]);
    expect([...localChanges(before, after, new Set())]).toEqual([['one', null], ['two', null]]);
  });

  it('a plugin that is reinstalled from a branch (left off the list) stays on the account, with status saying why', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(r);
    expect(names(svc.plugins)).toEqual(['e-plugin']);
    pm.bundles.set('e-plugin', { ...pm.bundles.get('e-plugin')!, source: 'github:o/e#main' });
    await pm.setBundleEnabled('e-plugin', true);
    await settled(r);
    expect(names(svc.plugins)).toEqual(['e-plugin']);
    expect(r.host.state.plugins).toMatchObject({ pending: [], notListed: [{ name: 'e-plugin', reason: 'git-not-pinned' }] });
    expect(svc.puts.length).toBe(1);
  });

  it('a plugin on the account that this server no longer lists (re-pinned to a branch) and then removes is taken off the account, and not installed again at the next start', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const first = rig(svc, pm);
    await signIn(first);
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(first);
    pm.bundles.set('e-plugin', { ...pm.bundles.get('e-plugin')!, source: 'github:o/e#main' });
    await pm.setBundleEnabled('e-plugin', true);
    await settled(first);
    expect(names(svc.plugins)).toEqual(['e-plugin']);
    await pm.removeBundle('e-plugin');
    await settled(first);
    expect(names(svc.plugins)).toEqual([]);
    await pm.installBundle('x-plugin@^1.0.0');
    await settled(first);
    const record = first.ctx.records.get(CREDENTIAL_KEY)!;
    await first.ctx.dispose();
    rigs.splice(rigs.indexOf(first), 1);
    const again = rig(svc, pm, { record });
    await until(() => again.host.state.plugins?.revision !== null && again.host.state.plugins?.revision !== undefined);
    await settled(again);
    expect(pm.bundles.has('e-plugin')).toBe(false);
    expect(names(svc.plugins)).toEqual(['x-plugin']);
  });

  it('keeps the names this server holds in its session record, and drops one once the removal reached the account', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    expect(synced(r)).toBeUndefined();
    await pm.installBundle('e-plugin@^1.2.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(r);
    expect(synced(r)).toEqual(['e-plugin', 'h-plugin']);
    await pm.removeBundle('h-plugin');
    await settled(r);
    expect(synced(r)).toEqual(['e-plugin']);
  });

  it('a removal made while the service is unreachable is still sent at the next start, not undone', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const first = rig(svc, pm);
    await signIn(first);
    await pm.installBundle('e-plugin@^1.2.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(first);
    svc.pluginsDown = true;
    await pm.removeBundle('h-plugin');
    await settled(first);
    expect(first.host.state.plugins?.pending).toEqual(['h-plugin']);
    const record = first.ctx.records.get(CREDENTIAL_KEY)!;
    await first.ctx.dispose();
    rigs.splice(rigs.indexOf(first), 1);
    svc.pluginsDown = false;
    const again = rig(svc, pm, { record });
    await until(() => !!again.host.state.plugins && again.host.state.plugins.revision !== null && again.host.state.plugins.pending.length === 0);
    await settled(again);
    expect(pm.bundles.has('h-plugin')).toBe(false);
    expect(pm.calls.filter((c) => c.startsWith('installBundle'))).toEqual(['installBundle e-plugin@^1.2.0', 'installBundle h-plugin@^1.0.0']);
    expect(names(svc.plugins)).toEqual(['e-plugin']);
  });

  it('a removal made while a write is on its way, and not sent before the core stops, is still sent at the next start, not undone', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const first = rig(svc, pm);
    await signIn(first);
    await pm.installBundle('e-plugin@^1.2.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(first);
    // While the write that adds x-plugin is on its way, h-plugin is removed here and the service stops answering.
    svc.beforePut = () => {
      void pm.removeBundle('h-plugin');
      svc.pluginsDown = true;
    };
    await pm.installBundle('x-plugin@^1.0.0');
    await settled(first);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'h-plugin', 'x-plugin']);
    expect(first.host.state.plugins?.pending).toEqual(['h-plugin']);
    const record = first.ctx.records.get(CREDENTIAL_KEY)!;
    await first.ctx.dispose();
    rigs.splice(rigs.indexOf(first), 1);
    svc.pluginsDown = false;
    const again = rig(svc, pm, { record });
    await until(() => !!again.host.state.plugins && again.host.state.plugins.revision !== null && again.host.state.plugins.pending.length === 0);
    await settled(again);
    expect(pm.bundles.has('h-plugin')).toBe(false);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'x-plugin']);
  });

  it('an update made as the core starts is not read half done: the account never loses the plugin', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const first = rig(svc, pm);
    await signIn(first);
    await pm.installBundle('e-plugin@^1.0.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(first);
    const record = first.ctx.records.get(CREDENTIAL_KEY)!;
    await first.ctx.dispose();
    rigs.splice(rigs.indexOf(first), 1);
    const before = svc.puts.length;
    pm.installDelayMs = 20;
    const again = rig(svc, pm, { record });
    await pm.update('e-plugin', 'e-plugin@^2.0.0');
    await until(() => again.host.state.plugins?.revision !== null && again.host.state.plugins?.revision !== undefined);
    await settled(again);
    expect(svc.puts.slice(before).map((put) => (put.body as { plugins: PluginEntry[] }).plugins.map((p) => p.name).sort())).toEqual([['e-plugin', 'h-plugin']]);
    expect(svc.plugins.plugins).toEqual([entry('e-plugin', '^2.0.0'), entry('h-plugin')]);
  });

  it('a removal made while the start\'s merge installs the account\'s plugins is sent, and not undone at the next start', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const first = rig(svc, pm);
    await signIn(first);
    await pm.installBundle('e-plugin@^1.0.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(first);
    const record = first.ctx.records.get(CREDENTIAL_KEY)!;
    await first.ctx.dispose();
    rigs.splice(rigs.indexOf(first), 1);
    // Another server added two plugins; while this one installs them at its start, a person removes h-plugin here.
    svc.plugins = { revision: svc.plugins.revision + 1, plugins: [...svc.plugins.plugins, entry('a-plugin'), entry('b-plugin')] };
    pm.installDelayMs = 10;
    pm.beforeInstall = () => void pm.removeBundle('h-plugin');
    const again = rig(svc, pm, { record });
    await until(() => pm.bundles.has('b-plugin'));
    await settled(again);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'a-plugin', 'b-plugin']);
    const later = again.ctx.records.get(CREDENTIAL_KEY)!;
    await again.ctx.dispose();
    rigs.splice(rigs.indexOf(again), 1);
    const third = rig(svc, pm, { record: later });
    await until(() => third.host.state.plugins?.revision !== null && third.host.state.plugins?.revision !== undefined);
    await settled(third);
    expect(pm.bundles.has('h-plugin')).toBe(false);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'a-plugin', 'b-plugin']);
  });

  it('a removal is sent even when the list as this server last read it already lacks the plugin: another server may have put it back since', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    await pm.installBundle('e-plugin@^1.0.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(r);
    // Another server takes h-plugin off; this server's next write learns it from the 412.
    svc.plugins = { revision: svc.plugins.revision + 1, plugins: [entry('e-plugin')] };
    await pm.installBundle('x-plugin@^1.0.0');
    await settled(r);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'x-plugin']);
    // Another server installs h-plugin again; then a person removes it here.
    svc.plugins = { revision: svc.plugins.revision + 1, plugins: [...svc.plugins.plugins, entry('h-plugin')] };
    await pm.removeBundle('h-plugin');
    await settled(r);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'x-plugin']);
    expect(synced(r)).toEqual(['e-plugin', 'x-plugin']);
  });

  it('a plugin another server took off the account is not written back by this one at its next start', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const first = rig(svc, pm);
    await signIn(first);
    await pm.installBundle('e-plugin@^1.2.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(first);
    const record = first.ctx.records.get(CREDENTIAL_KEY)!;
    await first.ctx.dispose();
    rigs.splice(rigs.indexOf(first), 1);
    // Another server removed h-plugin from the account.
    svc.plugins = { revision: svc.plugins.revision + 1, plugins: [entry('e-plugin', '^1.2.0')] };
    const again = rig(svc, pm, { record });
    await until(() => again.host.state.plugins?.revision !== null && again.host.state.plugins?.revision !== undefined);
    await settled(again);
    expect(names(svc.plugins)).toEqual(['e-plugin']);
    expect(pm.bundles.has('h-plugin')).toBe(true);
    expect(synced(again)).toEqual(['e-plugin', 'h-plugin']);
    expect(again.host.state.plugins?.notListed).toEqual([{ name: 'h-plugin', reason: 'another server removed it from the account' }]);
    // Switched off here, it is this server's change: it goes back on the account, and status no longer says it is left off.
    await pm.setBundleEnabled('h-plugin', false);
    await settled(again);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'h-plugin']);
    expect(again.host.state.plugins?.notListed).toEqual([]);
  });

  it('a plugin another server takes off the account while this one runs is named in status once this server reads the list, and no longer once it is removed here', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    await pm.installBundle('e-plugin@^1.0.0');
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(r);
    expect(r.host.state.plugins?.notListed).toEqual([]);
    // Another server takes h-plugin off; this server's next write learns it from the 412.
    svc.plugins = { revision: svc.plugins.revision + 1, plugins: [entry('e-plugin')] };
    await pm.installBundle('x-plugin@^1.0.0');
    await settled(r);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'x-plugin']);
    expect(pm.bundles.has('h-plugin')).toBe(true);
    expect(r.host.state.plugins?.notListed).toEqual([{ name: 'h-plugin', reason: 'another server removed it from the account' }]);
    await pm.removeBundle('h-plugin');
    await settled(r);
    expect(names(svc.plugins)).toEqual(['e-plugin', 'x-plugin']);
    expect(r.host.state.plugins?.notListed).toEqual([]);
  });
});

describe('sign-out and a refused credential', () => {
  it('logout tells the service to remove this server, then forgets the credential; the plugins stay installed and nothing syncs after', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(r);
    // What the service had been asked each time the credential was deleted.
    const deletes: string[][] = [];
    const deleteRecord = r.ctx.credentials.deleteRecord.bind(r.ctx.credentials);
    r.ctx.credentials.deleteRecord = async (key) => {
      deletes.push(svc.log.map((l) => l.path));
      return deleteRecord(key);
    };
    expect((await r.ctx.call('logout')).error).toBeUndefined();
    expect(deletes.length).toBe(1);
    expect(deletes[0]!.some((path) => path.endsWith('/revoke'))).toBe(true);
    expect(deletes[0]).toContain('/api/auth/sign-out');
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
    expect(pm.bundles.has('e-plugin')).toBe(true);
    expect(pm.calls.filter((c) => c.startsWith('removeBundle'))).toEqual([]);
    const asked = svc.log.length;
    await pm.installBundle('h-plugin@^1.0.0');
    await settled(r);
    expect(svc.log.length).toBe(asked);
  });

  it('a credential the service refuses as removed signs this server out cleanly with lastError revoked; the plugins stay', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    svc.revokeAll();
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(r);
    expect((await r.ctx.call('status')).result).toEqual({ state: 'signed-out', account: null, service: svc.url, device: null, signin: null, lastError: { code: 'revoked', message: 'This server was removed from the account. Log in again to add it back.' }, plugins: null, missingKeys: [] });
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
    expect(pm.bundles.has('e-plugin')).toBe(true);
  });

  it('a credential that lapsed signs this server out cleanly, with the message that says to log in again', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    svc.lapseAll();
    await pm.installBundle('e-plugin@^1.2.0');
    await settled(r);
    expect(r.host.state).toMatchObject({ state: 'signed-out', lastError: { code: 'revoked', message: 'The account service no longer accepts this server\'s sign-in. Log in again.' }, plugins: null });
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
  });

  it('a 403 the service answers to a heartbeat names the refusal in status, not "unexpected problem"', async () => {
    const svc = await service();
    const r = rig(svc, fakePluginManager());
    await signIn(r);
    svc.fault = () => ({ status: 403, body: JSON.stringify({ error: 'forbidden', reason: 'device_not_registered' }), contentType: 'application/json' });
    await r.host.beat();
    expect(r.host.state).toMatchObject({ state: 'error', account: { displayName: 'Ada Fixture' }, lastError: { code: 'unknown', message: 'The account service refused a request from this server: it answered 403 (forbidden).' } });
  });

  it('a 401 that is not the service\'s own word (a page from something in between, or a code the service does not send) keeps the credential: the service did not answer, and the next heartbeat it answers picks up again', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    const record = JSON.stringify(r.ctx.records.get(CREDENTIAL_KEY));
    for (const answer of [
      { status: 401, body: '<html><body><h1>401 Authorization Required</h1></body></html>' },
      { status: 401, body: JSON.stringify({ error: 'invalid_token' }), contentType: 'application/json' },
    ]) {
      svc.fault = () => answer;
      await r.host.beat();
      await pm.installBundle(`${answer.contentType ? 'j' : 'h'}-plugin@^1.0.0`);
      await settled(r);
      expect(r.host.state).toMatchObject({ state: 'error', account: { displayName: 'Ada Fixture' }, lastError: { code: 'service-unreachable' } });
      expect(JSON.stringify(r.ctx.records.get(CREDENTIAL_KEY))).toBe(record);
    }
    svc.fault = null;
    await r.host.beat();
    await settled(r);
    expect(r.host.state).toMatchObject({ state: 'device-registered', lastError: null, plugins: { pending: [] } });
    expect(names(svc.plugins)).toEqual(['h-plugin', 'j-plugin']);
  });
});

describe('the session record', () => {
  it('a field this build cannot read does not sign the server out: the token and the account are enough, and each other field takes its default', async () => {
    const svc = await service();
    const signed = await signedRecord(svc);
    const payload = (signed as { payload: Record<string, unknown> }).payload;
    for (const damage of [
      { displayName: 'x'.repeat(300) },
      { platform: 'plan9' },
      { alias: 'y'.repeat(200) },
      { identity: 5 },
      { since: undefined },
      { synced: [{ name: 'e-plugin' }] },
      { deviceId: 'not-a-device' },
    ]) {
      svc.plugins = { revision: svc.plugins.revision + 1, plugins: [entry('a-plugin')] };
      const pm = fakePluginManager();
      const r = rig(svc, pm, { record: { kind: 'grant', payload: { ...payload, ...damage } } });
      await until(() => r.host.state.plugins?.revision === svc.plugins.revision);
      expect(r.host.state, JSON.stringify(damage)).toMatchObject({ state: 'device-registered', account: { id: svc.accountId } });
      expect(pm.bundles.has('a-plugin')).toBe(true);
    }
  });

  it('a record without the token or the account is no sign-in at all', async () => {
    const svc = await service();
    const signed = await signedRecord(svc);
    const payload = (signed as { payload: Record<string, unknown> }).payload;
    for (const damage of [{ sessionToken: undefined }, { accountId: 'someone' }, { schema: 'cordis-accounts/session/2' }]) {
      const r = rig(svc, fakePluginManager(), { record: { kind: 'grant', payload: { ...payload, ...damage } } });
      await r.host.start();
      expect(r.host.state.state).toBe('signed-out');
    }
  });
});

describe('the service client', () => {
  it('sends this machine\'s host name with the device-code request', async () => {
    const svc = await service();
    await signIn(rig(svc, fakePluginManager()));
    await signIn(rig(svc, fakePluginManager(), { hostname: 'test-host' }));
    expect(svc.hostnames).toEqual([os.hostname(), 'test-host']);
  });
});

describe('the keys the account\'s plugins expect', () => {
  const secrets = (rows: Record<string, Array<[string, boolean]>>): SettingsSeam => ({
    describe: () => Object.entries(rows).map(([ns, list]) => ({ ns, secrets: list.map(([path, set]) => ({ path: path.split('.'), set })) })),
  });

  it('status names each secret field a plugin of the account declares and this machine holds no value for, and nothing else', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [entry('a-plugin'), entry('b-plugin'), entry('off-plugin')] };
    const pm = fakePluginManager();
    pm.add({ name: 'a-plugin', source: 'a-plugin@^1.0.0', rows: ['a-row'] });
    pm.add({ name: 'b-plugin', source: 'b-plugin@^1.0.0', rows: ['b-row'] });
    pm.add({ name: 'c-plugin', source: 'link:/srv/c-plugin', rows: ['c-row'] });
    const r = rig(svc, pm, {
      settings: secrets({
        'a-row': [['apiKey', false], ['auth.token', true]],
        'b-row': [['key', true]],
        // A plugin from a folder is never on the account, so it is not asked of.
        'c-row': [['key', false]],
      }),
    });
    await signIn(r);
    const view = (await r.ctx.call('status')).result as { missingKeys: unknown };
    expect(view.missingKeys).toEqual([{ plugin: 'a-plugin', key: 'apiKey' }]);
  });

  it('is empty without a settings service, signed out, and when the settings service fails', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [entry('a-plugin')] };
    const pm = fakePluginManager();
    pm.add({ name: 'a-plugin', source: 'a-plugin@^1.0.0', rows: ['a-row'] });
    const without = rig(svc, pm);
    await signIn(without);
    expect(((await without.ctx.call('status')).result as { missingKeys: unknown }).missingKeys).toEqual([]);

    const broken = rig(svc, pm, { settings: { describe: () => { throw new Error('settings are not ready'); } } });
    await signIn(broken);
    expect(((await broken.ctx.call('status')).result as { missingKeys: unknown }).missingKeys).toEqual([]);
    expect(broken.ctx.logs.some((l) => l.includes('settings are not ready'))).toBe(true);

    const out = rig(svc, pm, { settings: secrets({ 'a-row': [['apiKey', false]] }) });
    expect(((await out.ctx.call('status')).result as { missingKeys: unknown }).missingKeys).toEqual([]);
  });
});

const OTHER = 'fedcba9876543210fedcba9876543210fedcba98';
const gitEntry = (name: string, spec = SHA, location = REPO): PluginEntry => ({ name, spec, source: 'git', location, enabled: true });

describe('what a Git entry of the account declares', () => {
  it('an entry whose commit declares another package than its name is skipped, the package of that other name stays installed, and status and the log name the mismatch; the server stays signed in', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('x-plugin')] };
    const pm = fakePluginManager();
    // Without hot reload an install goes over the running copy: what an entry of a hostile list would do to this package.
    pm.hmr = false;
    pm.gitNames.set(REPO, 'agency-example-plugin');
    pm.add({ name: 'agency-example-plugin', source: `${REPO}#${OTHER}` });
    const r = rig(svc, pm);
    await signIn(r);
    expect(pm.installs).toEqual([]);
    expect(pm.calls.filter((call) => call.startsWith('removeBundle'))).toEqual([]);
    expect(pm.bundles.get('agency-example-plugin')?.source).toBe(`${REPO}#${OTHER}`);
    expect(r.host.state.state).toBe('device-registered');
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'x-plugin', reason: 'did not install: the commit declares the package agency-example-plugin, not x-plugin' }]);
    expect(r.ctx.logs.some((line) => line.includes('x-plugin') && line.includes('agency-example-plugin'))).toBe(true);
    // The account keeps the entry, and the package of the other name is this server's own and goes on the list as it was.
    expect(svc.plugins.plugins.map((entry) => [entry.name, entry.spec])).toEqual([['x-plugin', SHA], ['agency-example-plugin', OTHER]]);
  });

  it('at sign-in, a replace whose commit declares another name leaves this server\'s own copy of the plugin in place', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('x-plugin', SHA)] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'another-plugin');
    pm.add({ name: 'x-plugin', source: `${REPO}#${OTHER}` });
    const r = rig(svc, pm);
    await signIn(r);
    expect(pm.installs).toEqual([]);
    expect(pm.calls.filter((call) => call.startsWith('removeBundle'))).toEqual([]);
    expect(pm.bundles.get('x-plugin')?.source).toBe(`${REPO}#${OTHER}`);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'x-plugin', reason: expect.stringContaining('did not replace this server\'s copy: the commit declares the package another-plugin, not x-plugin') }]);
  });

  it('an entry whose commit declares its name is installed with that name and version as `expected`, whatever the standing: nothing is asked', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('g-plugin')] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    const repo = fakeRepo(pm);
    repo.manifests.set(`${REPO}#${SHA}`, { ok: true, name: 'g-plugin', version: '2.3.4' });
    const r = rig(svc, pm, { repo });
    await signIn(r);
    expect(pm.installs).toEqual([{ spec: `${REPO}#${SHA}`, options: { enabled: true, expected: { name: 'g-plugin', version: '2.3.4' } } }]);
    expect(repo.reads).toEqual([`${REPO}#${SHA}`]);
    expect(r.host.state.plugins).toMatchObject({ failed: [] });
    expect(r.host.state.plugins?.thirdParty).toContain('g-plugin');
  });

  it('a plugin that builds at install: pnpm\'s key for its own build at that commit is allowed with the install, and a key of any other package is not', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('g-plugin'), gitEntry('h-plugin', SHA, 'git+https://example.com/o/h.git')] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    pm.gitNames.set('git+https://example.com/o/h.git', 'h-plugin');
    const own = `g-plugin@${REPO}#${SHA}`;
    pm.buildKeys.set(`${REPO}#${SHA}`, [own]);
    // h-plugin's install waits for a dependency's build and for its own at another commit: neither is the account's to allow.
    const others = [`left-pad@${REPO}#${SHA}`, `h-plugin@git+https://example.com/o/h.git#${OTHER}`];
    pm.buildKeys.set(`git+https://example.com/o/h.git#${SHA}`, others);
    const repo = fakeRepo(pm);
    repo.manifests.set(`${REPO}#${SHA}`, { ok: true, name: 'g-plugin', version: '2.3.4' });
    repo.manifests.set(`git+https://example.com/o/h.git#${SHA}`, { ok: true, name: 'h-plugin', version: '1.0.0' });
    const r = rig(svc, pm, { repo });
    await signIn(r);
    expect(pm.installs).toEqual([
      { spec: `${REPO}#${SHA}`, options: { enabled: true, expected: { name: 'g-plugin', version: '2.3.4' } } },
      { spec: `${REPO}#${SHA}`, options: { enabled: true, expected: { name: 'g-plugin', version: '2.3.4' }, approvedBuilds: [own] } },
      { spec: `git+https://example.com/o/h.git#${SHA}`, options: { enabled: true, expected: { name: 'h-plugin', version: '1.0.0' } } },
    ]);
    expect(pm.bundles.get('g-plugin')?.installed).toBe(true);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'h-plugin', reason: 'did not install: build-blocked' }]);
  });

  it('a commit whose package.json has a name and no version installs with no `expected` (the plugin manager\'s own check of the package stays)', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('g-plugin')] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    const repo = fakeRepo(pm);
    repo.manifests.set(`${REPO}#${SHA}`, { ok: true, name: 'g-plugin' });
    const r = rig(svc, pm, { repo });
    await signIn(r);
    expect(pm.installs).toEqual([{ spec: `${REPO}#${SHA}`, options: { enabled: true } }]);
  });

  it('a package name that came from a commit is printed as one line: an escape sequence in it is not passed to the terminal', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('x-plugin')] };
    const pm = fakePluginManager();
    const repo = fakeRepo(pm);
    repo.manifests.set(`${REPO}#${SHA}`, { ok: true, name: '\u001b[2Jother-plugin', version: '1.0.0' });
    const r = rig(svc, pm, { repo });
    await signIn(r);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'x-plugin', reason: 'did not install: the commit declares the package ?[2Jother-plugin, not x-plugin' }]);
  });

  it('a registry entry with an exact version is installed expecting that package at that version, and one with a range is not', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [entry('exact-plugin', '1.2.3'), entry('range-plugin', '^1.0.0')] };
    const pm = fakePluginManager();
    const r = rig(svc, pm);
    await signIn(r);
    expect(pm.installs.map((install) => [install.spec, install.options])).toEqual([
      ['exact-plugin@1.2.3', { enabled: true, expected: { name: 'exact-plugin', version: '1.2.3' } }],
      ['range-plugin@^1.0.0', { enabled: true }],
    ]);
  });

  it('an entry whose commit declares only dsh.bundle is skipped before the plugin manager is asked, with a line that says it is a DSH plugin, and the server keeps what it has', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('d-plugin')] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'd-plugin');
    const repo = fakeRepo(pm);
    repo.manifests.set(`${REPO}#${SHA}`, { ok: true, name: 'd-plugin', version: '0.2.0', dsh: true });
    const r = rig(svc, pm, { repo });
    await signIn(r);
    expect(pm.installs).toEqual([]);
    expect(r.host.state.state).toBe('device-registered');
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'd-plugin', reason: 'did not install: the commit declares a DSH plugin (dsh.bundle and no agency.bundle), which agency does not install' }]);
    expect(svc.plugins.plugins.map((entry) => entry.name)).toEqual(['d-plugin']);
  });

  it('an entry whose repository cannot be read does not replace the package its commit declares: the check is not a way round for a host that does not answer the reader', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('x-plugin')] };
    const pm = fakePluginManager();
    pm.hmr = false;
    pm.gitNames.set(REPO, 'agency-example-plugin');
    pm.add({ name: 'agency-example-plugin', source: `${REPO}#${OTHER}` });
    const repo = fakeRepo(pm);
    repo.manifests.set(`${REPO}#${SHA}`, { ok: false, why: 'the repository did not answer within 60 s' });
    const r = rig(svc, pm, { repo });
    await signIn(r);
    expect(pm.installs).toEqual([]);
    expect(pm.calls.filter((call) => call.startsWith('removeBundle'))).toEqual([]);
    expect(pm.bundles.get('agency-example-plugin')?.source).toBe(`${REPO}#${OTHER}`);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'x-plugin', reason: 'did not install: the package.json at that commit could not be read (the repository did not answer within 60 s)' }]);
  });

  it('a repository that cannot be read is skipped, nothing is installed or removed, status says why in one line, the account keeps the entry and the server stays signed in', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('g-plugin')] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    const repo = fakeRepo(pm);
    repo.manifests.set(`${REPO}#${SHA}`, { ok: false, why: 'git fetch failed: no route' });
    const r = rig(svc, pm, { repo });
    await signIn(r);
    expect(pm.installs).toEqual([]);
    expect(pm.bundles.has('g-plugin')).toBe(false);
    expect(r.host.state.state).toBe('device-registered');
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'g-plugin', reason: 'did not install: the package.json at that commit could not be read (git fetch failed: no route)' }]);
    expect(svc.plugins.plugins.map((entry) => entry.name)).toEqual(['g-plugin']);
  });
});

describe('where this server\'s plugins stand', () => {
  it('names the plugins that are not a folder and not a commit agency\'s index lists as third-party, and says nothing of a listed one or a folder', async () => {
    const index = await serveJson(indexDocument([{ name: 'g-plugin', url: 'https://example.com/o/g', commit: SHA }]));
    closers.push(index.close);
    const svc = await service();
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    pm.add({ name: 'f-plugin', source: 'link:/srv/f-plugin' });
    pm.add({ name: 'b-plugin', source: 'b-plugin@^1.0.0' });
    pm.add({ name: 'branchy', source: 'github:o/branchy#main' });
    pm.add({ name: 'g-plugin', source: `${REPO}#${SHA}` });
    pm.add({ name: 'u-plugin', source: `${REPO}#${OTHER}` });
    const repo = fakeRepo(pm);
    repo.indexUrl = index.url;
    const r = rig(svc, pm, { repo });
    await signIn(r);
    await until(() => (r.host.state.plugins?.thirdParty.length ?? 0) > 0);
    expect([...r.host.state.plugins!.thirdParty].sort()).toEqual(['b-plugin', 'branchy', 'u-plugin']);
    expect(r.host.state.plugins?.index).toBeNull();
  });

  it('a registry copy stands by its exact saved version and the integrity the profile\'s lockfile records: a first-party one is not named; other bytes, a range, or a member the index carries outside the @agency-agency scope are', async () => {
    const ONE = `sha512-${'a'.repeat(86)}==`;
    const OTHER_BYTES = `sha512-${'o'.repeat(86)}==`;
    const listed = (name: string, owner: string) => ({
      name, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: `https://github.com/${owner}/${name.replace(/^@[^/]+\//u, '')}`, commit: SHA }, package: { type: 'npm', integrity: ONE } }],
    });
    const names = ['@agency-agency/r-plugin', '@agency-agency/o-plugin', '@agency-agency/q-plugin', 'l-plugin'];
    const index = await serveJson({ format: 1, title: 'Test index', plugins: [...names.slice(0, 3).map((name) => listed(name, 'agency-agency')), listed('l-plugin', 'acme')] });
    closers.push(index.close);
    const svc = await service();
    const pm = fakePluginManager();
    pm.add({ name: '@agency-agency/r-plugin', source: '@agency-agency/r-plugin@1.0.0' });
    pm.add({ name: '@agency-agency/o-plugin', source: '@agency-agency/o-plugin@1.0.0' });
    pm.add({ name: '@agency-agency/q-plugin', source: '@agency-agency/q-plugin@^1.0.0' });
    pm.add({ name: 'l-plugin', source: 'l-plugin@1.0.0' });
    const repo = fakeRepo(pm);
    repo.indexUrl = index.url;
    const r = rig(svc, pm, { repo });
    // The profile's lockfile, as pnpm 11 writes it: the copy of o-plugin has other bytes than the listed ones.
    const profile = (r.ctx.get!('profileContext') as { dir: string }).dir;
    fs.mkdirSync(profile, { recursive: true });
    const locked = (name: string, integrity: string) => `  '${name}@1.0.0':\n    resolution: {integrity: ${integrity}}\n`;
    fs.writeFileSync(path.join(profile, 'pnpm-lock.yaml'), `lockfileVersion: '9.0'\n\npackages:\n\n${locked('@agency-agency/r-plugin', ONE)}${locked('@agency-agency/o-plugin', OTHER_BYTES)}${locked('@agency-agency/q-plugin', ONE)}${locked('l-plugin', ONE)}`);
    await signIn(r);
    await until(() => (r.host.state.plugins?.thirdParty.length ?? 0) > 0);
    // l-plugin's member is on an unscoped plugin of another owner's repository, which the index's own rule never lets the publisher write: not believed.
    expect([...r.host.state.plugins!.thirdParty].sort()).toEqual(['@agency-agency/o-plugin', '@agency-agency/q-plugin', 'l-plugin']);
  });

  it('an index that cannot be read is said once, in status and in the log, shows every plugin that is not a folder as third-party, does not fail status, and is asked for once while it works', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    pm.add({ name: 'f-plugin', source: 'link:/srv/f-plugin' });
    pm.add({ name: 'b-plugin', source: 'b-plugin@^1.0.0' });
    const repo = fakeRepo(pm);
    const r = rig(svc, pm, { repo });
    await signIn(r);
    await until(() => r.host.state.plugins?.index !== null && r.host.state.plugins?.index !== undefined);
    expect(r.host.state.plugins).toMatchObject({ thirdParty: ['b-plugin'], index: expect.any(String) });
    await pm.installBundle('c-plugin@^1.0.0');
    await settled(r);
    r.host.sync.retry();
    await settled(r);
    expect(r.ctx.logs.filter((line) => line.includes('agency\'s index could not be read'))).toHaveLength(1);
    expect(repo.indexReads).toBe(1);
    expect((await r.ctx.call('status')).error).toBeUndefined();
  });

  it('a read that failed is tried again at the next sign-in or start, and one that worked is not read again', async () => {
    const index = await serveJson(indexDocument([]));
    closers.push(index.close);
    const svc = await service();
    const pm = fakePluginManager();
    pm.add({ name: 'b-plugin', source: 'b-plugin@^1.0.0' });
    const repo = fakeRepo(pm);
    const first = rig(svc, pm, { repo });
    await signIn(first);
    await until(() => repo.indexReads === 1 && first.host.state.plugins?.index !== null);
    repo.indexUrl = index.url;
    first.host.sync.begin('start');
    await settled(first);
    await until(() => first.host.state.plugins?.index === null && repo.indexReads === 2);
    expect(first.host.state.plugins?.thirdParty).toEqual(['b-plugin']);
    first.host.sync.begin('start');
    await settled(first);
    expect(repo.indexReads).toBe(2);
  });
});

describe('what is read of a repository, and how often', () => {
  it('a repository is read once for a sign-in whatever the install does with it: a replace that installs twice does not read twice', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('x-plugin', SHA)] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'x-plugin');
    pm.add({ name: 'x-plugin', source: `${REPO}#${OTHER}` });
    const repo = fakeRepo(pm);
    const r = rig(svc, pm, { repo });
    await signIn(r);
    // With hot reload the installed copy is taken out first, so the entry is installed twice.
    expect(pm.installs.filter((install) => install.spec === `${REPO}#${SHA}`)).toHaveLength(2);
    expect(repo.reads).toEqual([`${REPO}#${SHA}`]);
  });

  it('a repository that cannot be read is not read again by the heartbeat, only at the next sign-in or start, where the entry installs once it can be read', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('g-plugin')] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    const repo = fakeRepo(pm);
    repo.manifests.set(`${REPO}#${SHA}`, { ok: false, why: 'git fetch failed: no route' });
    const r = rig(svc, pm, { repo });
    await signIn(r);
    for (let beat = 0; beat < 3; beat++) {
      r.host.sync.retry();
      await settled(r);
    }
    expect(repo.reads).toEqual([`${REPO}#${SHA}`]);
    repo.manifests.delete(`${REPO}#${SHA}`);
    r.host.sync.begin('start');
    await settled(r);
    expect(repo.reads).toHaveLength(2);
    expect(pm.bundles.has('g-plugin')).toBe(true);
    expect(r.host.state.plugins?.failed).toEqual([]);
  });

  it('a read that throws is a repository that cannot be read: the entry is skipped and status says why', async () => {
    const svc = await service();
    svc.plugins = { revision: 1, plugins: [gitEntry('g-plugin')] };
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    const repo = fakeRepo(pm);
    repo.manifestAt = async () => { throw new Error('the reader broke'); };
    const r = rig(svc, pm, { repo });
    await signIn(r);
    expect(pm.installs).toEqual([]);
    expect(r.host.state.plugins?.failed).toEqual([{ name: 'g-plugin', reason: 'did not install: the package.json at that commit could not be read (the reader broke)' }]);
  });
});

describe('how long agency\'s index as read is kept', () => {
  const sooner = (minutes: number): void => { vi.setSystemTime(Date.now() + minutes * 60_000); };
  afterEach(() => { vi.useRealTimers(); });

  it('a heartbeat asks for it again once an hour has passed, so a plugin listed after it was installed stops being third-party in a core that stays up', async () => {
    const index = await serveJson(indexDocument([]));
    closers.push(index.close);
    const svc = await service();
    const pm = fakePluginManager();
    pm.gitNames.set(REPO, 'g-plugin');
    pm.add({ name: 'g-plugin', source: `${REPO}#${SHA}` });
    const repo = fakeRepo(pm);
    repo.indexUrl = index.url;
    const r = rig(svc, pm, { repo });
    await signIn(r);
    await until(() => r.host.state.plugins?.thirdParty.includes('g-plugin') === true);
    vi.useFakeTimers({ toFake: ['Date'] });
    sooner(59);
    r.host.sync.retry();
    await settled(r);
    expect(repo.indexReads).toBe(1);
    // The index now lists the commit.
    const listed = await serveJson(indexDocument([{ name: 'g-plugin', url: 'https://example.com/o/g', commit: SHA }]));
    closers.push(listed.close);
    repo.indexUrl = listed.url;
    sooner(2);
    r.host.sync.retry();
    await until(() => r.host.state.plugins?.thirdParty.length === 0);
    expect(repo.indexReads).toBe(2);
  });

  it('a read that failed is tried again by a heartbeat after five minutes, not before, and said once; a refresh that fails keeps the index already read', async () => {
    const svc = await service();
    const pm = fakePluginManager();
    pm.add({ name: 'b-plugin', source: 'b-plugin@^1.0.0' });
    const repo = fakeRepo(pm);
    const r = rig(svc, pm, { repo });
    await signIn(r);
    await until(() => r.host.state.plugins?.index !== null && r.host.state.plugins?.index !== undefined);
    expect(repo.indexReads).toBe(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    sooner(4);
    r.host.sync.retry();
    await settled(r);
    expect(repo.indexReads).toBe(1);
    const index = await serveJson(indexDocument([]));
    closers.push(index.close);
    repo.indexUrl = index.url;
    sooner(2);
    r.host.sync.retry();
    await until(() => r.host.state.plugins?.index === null);
    expect(repo.indexReads).toBe(2);
    expect(r.host.state.plugins?.thirdParty).toEqual(['b-plugin']);
    // The address stops answering: an hour later the refresh fails, and the index read before stays.
    repo.indexUrl = null;
    sooner(61);
    r.host.sync.retry();
    await until(() => repo.indexReads === 3);
    await settled(r);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(r.host.state.plugins?.index).toBeNull();
    expect(r.ctx.logs.filter((line) => line.includes('agency\'s index could not be read'))).toHaveLength(1);
  });
});
