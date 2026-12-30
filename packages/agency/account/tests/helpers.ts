// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/helpers.ts.
// Changed: `fakeService` and `until` are as written, but for the profile endpoints (`/v1/profile/head`, `/v1/profile/snapshots/:id`), which the service no longer has and the plugin no longer asks, and the heartbeat's `lastSnapshotApplied`; `fakeCtx` loses the web server, the connection admission and the routes and gains a command table (`register`, and `call`, which is the donor's `request` helper made a command call: it runs a verb's handler with a signal and a `notify` that collects what it sends); `request`, `admittedHeaders`, `COOKIE` and the `.credentials`-less record map are not carried (web); `snapshotDir` is not carried (nothing restores). `fakeCtx` also records every credential key the plugin touches (for the assertion that no api key is read). Two regex groups in `fakeService` carry `!`, for the root check's `noUncheckedIndexedAccess`. New: `fakeService` keeps the account's plugin list as the wire contract says (`GET /v1/plugins` with its revision and ETag; `PUT /v1/plugins` with If-Match: 428 without it, 412 with the current list when it is stale, checked after the list as the service does, 422 naming the entry and the check it fails, 413 naming the limit for a list over 1000 entries or a body over 256 KB, as the service answers, the revision counted up), records each write (who wrote it, when, and the names the list held before one it saved) and the host name each device-code request carries, and can be made to drop (`pluginsDown`) or fail (`pluginsStatus`) the plugin list calls, or to take another server's write just before the next one (`beforePut`), and `fault` makes any request be dropped, left without an answer, delayed or answered by something that is not the service, and `lapseAll` makes every sign-in lapse without revoking a device; as the service does, it refuses the plugin list to a credential whose server has not registered (403 `device_not_registered`); `fakePluginManager` is the plugin manager's methods the sync calls, over a map of bundles, emitting `plugin-manager/changed` and the last `plugin-manager/install-log` chunk of an install as the plugin manager does, with installs that fail (`failInstall`) or install and fail to start (`failStart`), each change reported as a `plugin-manager/operation` started and settled around it, an install that takes time (`installDelayMs`), a hook run when the next install starts (`beforeInstall`), and `update`, which removes and installs as the plugin manager's update does with hot reload; `fakeCtx` takes one and hands it to `inject(['pluginManager'], ...)`, and collects what `ctx.logger.warn` is given. The fake service's `/v1/me` carries the account's GitHub link (`githubLogin`, default `ada`; null for none). `fakeCtx` takes a settings service (`settings`) for `ctx.get('settings')`, and a fake bundle can name its rows (`rows`). For the account seam: `fakeCtx` keeps what the plugin provides (`provided`, from `ctx.provide`) and the events it emits (`emitted`, from `ctx.emit`); `fakeService` records the body of each heartbeat (`heartbeats`), and answers `/v1/agencies*` and `/v1/keys*` as `seamAnswer` says (by default 200 with an ETag), refusing them as it refuses the plugin list to a credential it does not take or whose server has not registered, and records each (`seamRequests`: method, path with its query, If-Match, If-None-Match, body, credential).
// Fake Cordis ctx and a small fake account service, both on 127.0.0.1 port 0.
// The fake ctx models the contracts of the DSH seams it stands for (credentials records, authorization flows
// with NOT_COMMITTED) and the command table; it is not DSH.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { CommandCall, CommandSpec } from '@agency-agency/commands';
import type { BundleInfo, ChangeResult, InstallBundleOptions, PluginChange, PluginInstallLogChunk, PluginOperation, PluginOperationId } from '@agency-agency/plugin-manager';
import { fetchAgencyIndex, type AgencyIndex } from '@agency-agency/repo-facts';
import { newId } from '../src/contracts-ids.ts';
import type { SettingsSeam } from '../src/keys.ts';
import type { ManifestRead, RepoReader } from '../src/repository.ts';
import type { DeviceCapabilityReport } from '../src/contracts-device.ts';
import type { PluginEntry } from '../src/contracts-plugins.ts';
import type { AuthorizationFlow, AuthorizationInteraction, CredentialRecord, HostContext, PluginManagerContext, PluginManagerEvents, PluginManagerSeam } from '../src/seams.ts';

export interface Called {
  /** What the handler answered, or the error it threw. */
  result: unknown;
  error: unknown;
  /** The notifications the handler sent, in order. */
  notices: object[];
}

export interface FakeCtx extends HostContext {
  records: Map<string, CredentialRecord>;
  flows: Map<string, AuthorizationFlow>;
  commandTable: Map<string, CommandSpec>;
  /** Every credential key a record operation named. */
  touched: Set<string>;
  /** What the plugin gave `ctx.logger.warn`, formatted. */
  logs: string[];
  /** The services the plugin provided (`ctx.provide`). */
  provided: Map<string, unknown>;
  /** The events the plugin emitted (`ctx.emit`), in order. */
  emitted: string[];
  /** Run a verb as the command table does: its handler with a signal and a notify. */
  call(name: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<Called>;
  dispose(): Promise<void>;
}

export function fakeCtx(opts: { home: string; pluginManager?: FakePluginManager; settings?: SettingsSeam }): FakeCtx {
  const records = new Map<string, CredentialRecord>();
  const flows = new Map<string, AuthorizationFlow>();
  const commandTable = new Map<string, CommandSpec>();
  const running = new Map<string, AbortController>();
  const touched = new Set<string>();
  const disposers: (() => void)[] = [];
  const lastCommit = new Map<string, number>();
  const logs: string[] = [];
  const provided = new Map<string, unknown>();
  const emitted: string[] = [];
  const ctx: FakeCtx = {
    records,
    flows,
    commandTable,
    touched,
    logs,
    provided,
    emitted,
    provide(name, value) {
      if (provided.has(name)) throw new Error(`service ${name} provided twice`);
      provided.set(name, value);
      const off = () => provided.delete(name);
      disposers.push(off);
      return off;
    },
    emit(name) {
      emitted.push(name);
    },
    logger: {
      warn(format, ...args) {
        logs.push(format.replace(/%s/g, () => String(args.shift())));
      },
    },
    inject(_deps, callback) {
      const pm = opts.pluginManager;
      if (!pm) return undefined;
      const scope: PluginManagerContext = {
        pluginManager: pm,
        on(name, listener) {
          const off = pm.listen(name, listener);
          disposers.push(off);
          return off;
        },
        effect(execute) {
          disposers.push(execute());
          return undefined;
        },
      };
      (callback as (ctx: PluginManagerContext) => void)(scope);
      return undefined;
    },
    commands: {
      register(spec) {
        if (commandTable.has(spec.name)) throw new Error(`duplicate command ${spec.name}`);
        commandTable.set(spec.name, spec);
        const off = () => commandTable.delete(spec.name);
        disposers.push(off);
        return off;
      },
    },
    credentials: {
      async readRecord(key) {
        touched.add(key);
        return records.get(key);
      },
      async modifyRecord(key, mutate) {
        touched.add(key);
        const next = await mutate(records.get(key));
        if (next !== undefined) {
          records.set(key, JSON.parse(JSON.stringify(next)));
          lastCommit.set(key, (lastCommit.get(key) ?? 0) + 1);
        }
      },
      async deleteRecord(key) {
        touched.add(key);
        records.delete(key);
      },
    },
    authorization: {
      registerFlow(flow) {
        if (flows.has(flow.key)) throw new Error('duplicate flow');
        flows.set(flow.key, flow);
        return () => flows.delete(flow.key);
      },
      async begin({ key, interaction, signal }: { key: string; interaction: AuthorizationInteraction; signal?: AbortSignal }) {
        const flow = flows.get(key);
        if (!flow) throw Object.assign(new Error('NO_FLOW'), { code: 'NO_FLOW' });
        if (running.has(key)) throw Object.assign(new Error('ALREADY_IN_FLIGHT'), { code: 'ALREADY_IN_FLIGHT' });
        const controller = new AbortController();
        running.set(key, controller);
        const before = lastCommit.get(key) ?? 0;
        const all = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        try {
          await flow.run({ method: flow.methods[0].id, signal: all, notify: (n) => interaction.notify(n), prompt: (p) => interaction.prompt(p) });
        } catch (e) {
          if (all.aborted) return { status: 'cancelled' as const };
          throw e;
        } finally {
          running.delete(key);
        }
        if ((lastCommit.get(key) ?? 0) === before || !records.has(key)) throw Object.assign(new Error('NOT_COMMITTED'), { code: 'NOT_COMMITTED' });
        return { status: 'authorized' as const };
      },
      cancel(key) {
        running.get(key)?.abort(new Error('cancelled'));
      },
    },
    effect(execute) {
      disposers.push(execute());
      return undefined;
    },
    get(name) {
      if (name === 'settings') return opts.settings;
      return name === 'profileContext' ? { name: 'default', home: opts.home, dir: path.join(opts.home, 'profiles', 'default') } : undefined;
    },
    async call(name, params = {}, signal = new AbortController().signal) {
      const spec = commandTable.get(name);
      if (!spec) throw new Error(`no command ${name}`);
      const notices: object[] = [];
      const call: CommandCall = { signal, notify: (n) => (notices.push(n), true) };
      try {
        return { result: await spec.handler(params, call), error: undefined, notices };
      } catch (error) {
        return { result: undefined, error, notices };
      }
    },
    async dispose() {
      for (const d of disposers.reverse()) d();
    },
  };
  return ctx;
}

const homes: string[] = [];

/** A scratch home; `removeHomes` takes every one made so far away. */
export function tmpHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-account-'));
  homes.push(home);
  return home;
}

export function removeHomes(): void {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
}

// ---------------------------------------------------------------------- fake service

export interface FakeService {
  url: string;
  port: number;
  log: { method: string; path: string; auth: string | null }[];
  accountId: string;
  displayName: string;
  /** The GitHub login the account's link carries in `/v1/me`; null for an account with no GitHub sign-in. */
  githubLogin: string | null;
  devices: Map<string, { id: string; accountId: string; alias: string; token: string; report: DeviceCapabilityReport; revoked: boolean }>;
  /** The host name each device-code request carried (undefined when it carried none). */
  hostnames: (string | undefined)[];
  /** The account's plugin list. */
  plugins: { revision: number; plugins: PluginEntry[] };
  /** Each `PUT /v1/plugins`: its If-Match, its body, the status answered, the credential it came with, when it came (`performance.now()`), and the names the list held before (a saved one). */
  puts: { ifMatch: string | undefined; body: unknown; status: number; auth: string | null; at: number; before?: string[] }[];
  /** Names the service refuses in a write (422, check `refused-by-test`). */
  refuse: Set<string>;
  /** Drop every plugin list request without an answer (the client sees the service unreachable). */
  pluginsDown: boolean;
  /** Answer every plugin list request with this status instead (a 5xx). */
  pluginsStatus: number | null;
  /** Run once, just before the next write is checked: another server's write, or anything a test does then. It is given the writer's credential. */
  beforePut: ((auth: string | null) => void) | null;
  /** Asked first for every request: drop it, leave it without an answer, delay it, or answer as something that is not the service would. */
  fault: ((method: string, path: string) => Fault | null) | null;
  approve(userCode: string): void;
  deny(userCode: string): void;
  revokeAll(): void;
  /** Every sign-in lapses: the service no longer knows the tokens, and no device is revoked. */
  lapseAll(): void;
  /** The body of each heartbeat. */
  heartbeats: unknown[];
  /** Each request of the account seam (`/v1/agencies*`, `/v1/keys*`) the service took. */
  seamRequests: SeamRequest[];
  /** How the service answers a request of the account seam it took; default 200 `{ ok: true }` with ETag `"1"`. */
  seamAnswer: (request: SeamRequest) => { status: number; body?: unknown; etag?: string; contentType?: string };
  slowDownOnce: boolean;
  close(): Promise<void>;
}

/** A request of the account seam as the fake service took it. */
export interface SeamRequest {
  method: string;
  /** The path and its query. */
  url: string;
  ifMatch: string | undefined;
  ifNoneMatch: string | undefined;
  contentType: string | undefined;
  body: unknown;
  auth: string | null;
}

/** What `fault` does to a request: drop the connection, never answer, answer after a delay, or answer with this status and body. */
export type Fault = { drop: true } | { hang: true } | { delayMs: number } | { status: number; body: string; contentType?: string };

export async function fakeService(opts: { displayName?: string; githubLogin?: string | null } = {}): Promise<FakeService> {
  const accountId = newId('acct');
  const codes = new Map<string, { userCode: string; status: 'pending' | 'approved' | 'denied'; token?: string; polls: number }>();
  const tokens = new Set<string>();
  const svc: FakeService = {
    url: '',
    port: 0,
    log: [],
    accountId,
    displayName: opts.displayName ?? 'Ada Fixture',
    githubLogin: opts.githubLogin === undefined ? 'ada' : opts.githubLogin,
    devices: new Map(),
    hostnames: [],
    plugins: { revision: 0, plugins: [] },
    puts: [],
    refuse: new Set(),
    pluginsDown: false,
    pluginsStatus: null,
    beforePut: null,
    fault: null,
    slowDownOnce: false,
    approve(userCode) {
      for (const c of codes.values()) if (c.userCode === userCode) c.status = 'approved';
    },
    deny(userCode) {
      for (const c of codes.values()) if (c.userCode === userCode) c.status = 'denied';
    },
    revokeAll() {
      for (const d of svc.devices.values()) {
        d.revoked = true;
        tokens.delete(d.token);
      }
    },
    lapseAll() {
      tokens.clear();
    },
    heartbeats: [],
    seamRequests: [],
    seamAnswer: () => ({ status: 200, body: { ok: true }, etag: '"1"' }),
    close: async () => undefined,
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    const p = new URL(req.url ?? '/', 'http://x').pathname;
    const auth = (req.headers.authorization ?? '').replace(/^Bearer /, '') || null;
    svc.log.push({ method: req.method ?? '', path: p, auth });
    const fault = svc.fault?.(req.method ?? '', p) ?? null;
    if (fault !== null) {
      if ('drop' in fault) return void req.socket.destroy();
      if ('hang' in fault) return;
      if ('delayMs' in fault) await new Promise((resolve) => setTimeout(resolve, fault.delayMs));
      else {
        res.writeHead(fault.status, { 'content-type': fault.contentType ?? 'text/html' });
        return void res.end(fault.body);
      }
    }
    const send = (status: number, v: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(v));
    };
    const device = [...svc.devices.values()].find((d) => d.token === auth);
    const authed = auth !== null && tokens.has(auth);
    if (p === '/api/auth/device/code' && req.method === 'POST') {
      if (body.client_id !== 'cordis-host') return send(400, { error: 'invalid_client' });
      svc.hostnames.push(body.hostname);
      const dc = `dc-${randomUUID()}`;
      const userCode = Math.random().toString(36).slice(2, 10).toUpperCase().padEnd(8, 'X');
      codes.set(dc, { userCode, status: 'pending', polls: 0 });
      return send(200, { device_code: dc, user_code: userCode, verification_uri: '/device', verification_uri_complete: `/device?user_code=${userCode}`, expires_in: 1800, interval: 1 });
    }
    if (p === '/api/auth/device/token' && req.method === 'POST') {
      const c = codes.get(body.device_code);
      if (!c) return send(400, { error: 'invalid_grant' });
      c.polls++;
      if (svc.slowDownOnce) {
        svc.slowDownOnce = false;
        return send(400, { error: 'slow_down' });
      }
      if (c.status === 'denied') return send(400, { error: 'access_denied' });
      if (c.status === 'pending') return send(400, { error: 'authorization_pending' });
      codes.delete(body.device_code);
      const token = `tok-${randomUUID()}`;
      tokens.add(token);
      return send(200, { access_token: token, token_type: 'Bearer', expires_in: 2592000, scope: 'device' });
    }
    if (p === '/v1/me' && req.method === 'GET') {
      if (!authed) return send(401, { error: 'unauthorized' });
      return send(200, { id: accountId, createdAt: '2026-11-04T22:00:00Z', displayName: svc.displayName, links: svc.githubLogin === null ? [] : [{ id: 'link_fixture0000000000', provider: 'github', providerLogin: svc.githubLogin, linkedAt: '2026-11-04T22:00:00Z' }], e2eKeySlot: null });
    }
    if (p === '/v1/devices/register' && req.method === 'POST') {
      if (!authed) return send(401, { error: 'unauthorized' });
      const existing = [...svc.devices.values()].find((d) => d.token === auth);
      const d = existing ?? { id: newId('dev'), accountId, alias: 'quiet-otter-41', token: auth!, report: body, revoked: false };
      d.report = body;
      svc.devices.set(d.id, d);
      const now = '2026-11-04T22:00:00Z';
      return send(200, { id: d.id, accountId, alias: d.alias, sessionId: 'sess-fixture', report: body, registeredAt: now, lastContactAt: now });
    }
    const hb = p.match(/^\/v1\/devices\/([^/]+)\/(heartbeat|revoke)$/);
    if (hb && req.method === 'POST') {
      const d = svc.devices.get(hb[1]!);
      if (!d) return send(404, { error: 'not_found' });
      if (d.revoked || d.token !== auth) return send(401, { error: 'device_revoked' });
      if (hb[2] === 'heartbeat') return (svc.heartbeats.push(raw ? JSON.parse(raw) : undefined), send(200, { ok: true }));
      d.revoked = true;
      tokens.delete(d.token);
      return send(200, { ok: true });
    }
    if (p === '/api/auth/sign-out' && req.method === 'POST') {
      if (auth) tokens.delete(auth);
      return send(200, { success: true });
    }
    if (p === '/v1/plugins' && (req.method === 'GET' || req.method === 'PUT')) {
      if (svc.pluginsDown) return void req.socket.destroy();
      if (svc.pluginsStatus !== null) return send(svc.pluginsStatus, { error: 'internal' });
      if (device?.revoked) return send(401, { error: 'device_revoked' });
      if (!authed) return send(401, { error: 'unauthorized' });
      // As the service: a server's credential reaches the list only once that server has registered.
      if (!device) return send(403, { error: 'forbidden', reason: 'device_not_registered' });
      const answer = (status: number) => {
        res.writeHead(status, { 'content-type': 'application/json', etag: `"${svc.plugins.revision}"` });
        res.end(JSON.stringify(svc.plugins));
      };
      if (req.method === 'GET') return answer(200);
      const ifMatch = req.headers['if-match'];
      const put: FakeService['puts'][number] = { ifMatch, body, status: 0, auth, at: performance.now() };
      svc.puts.push(put);
      const refuse = (status: number, v: unknown) => ((put.status = status), send(status, v));
      if (svc.beforePut) {
        const other = svc.beforePut;
        svc.beforePut = null;
        other(auth);
      }
      if (ifMatch === undefined) return refuse(428, { error: 'precondition_required' });
      const entries: unknown = body.plugins;
      // As the service: the list is checked before its revision; a body over 256 KB or a list over 1000 entries is 413.
      if (Buffer.byteLength(raw) > 256 * 1024) return refuse(413, { error: 'payload_too_large', limit: 'bytes', max: 256 * 1024 });
      if (!Array.isArray(entries)) return refuse(422, { error: 'invalid_plugins', entry: null, check: 'list' });
      if (entries.length > 1000) return refuse(413, { error: 'payload_too_large', limit: 'entries', max: 1000 });
      const seen = new Set<string>();
      for (const [index, e] of entries.entries()) {
        const entry = e as Record<string, unknown>;
        const name = typeof entry.name === 'string' ? entry.name : index;
        const keys = Object.keys(entry).sort().join(',');
        if (keys !== 'enabled,location,name,source,spec') return refuse(422, { error: 'invalid_plugins', entry: name, check: 'fields' });
        if (typeof entry.name !== 'string' || typeof entry.spec !== 'string' || typeof entry.enabled !== 'boolean') return refuse(422, { error: 'invalid_plugins', entry: name, check: 'types' });
        if (entry.source !== 'registry' && entry.source !== 'git') return refuse(422, { error: 'invalid_plugins', entry: name, check: 'source' });
        if (entry.location !== null && typeof entry.location !== 'string') return refuse(422, { error: 'invalid_plugins', entry: name, check: 'location' });
        if (entry.source === 'git' && entry.location === null) return refuse(422, { error: 'invalid_plugins', entry: name, check: 'location' });
        for (const v of [entry.spec, entry.location]) {
          if (typeof v === 'string' && (v.includes('?') || /^[a-z+]+:\/\/[^/]*:[^/]*@/i.test(v) || /^(?:git\+)?https?:\/\/[^/]*@/i.test(v))) return refuse(422, { error: 'invalid_plugins', entry: name, check: 'credentials' });
        }
        if (seen.has(entry.name)) return refuse(422, { error: 'invalid_plugins', entry: name, check: 'unique' });
        seen.add(entry.name);
        if (svc.refuse.has(entry.name)) return refuse(422, { error: 'invalid_plugins', entry: name, check: 'refused-by-test' });
      }
      if (ifMatch !== `"${svc.plugins.revision}"`) return ((put.status = 412), answer(412));
      put.before = svc.plugins.plugins.map((entry) => entry.name);
      svc.plugins = { revision: svc.plugins.revision + 1, plugins: entries as PluginEntry[] };
      put.status = 200;
      return answer(200);
    }
    if (/^\/v1\/(?:agencies|keys)(?:\/|$)/.test(p)) {
      if (device?.revoked) return send(401, { error: 'device_revoked' });
      if (!authed) return send(401, { error: 'unauthorized' });
      if (!device) return send(403, { error: 'forbidden', reason: 'device_not_registered' });
      const header = (name: string) => (typeof req.headers[name] === 'string' ? (req.headers[name] as string) : undefined);
      const request: SeamRequest = { method: req.method ?? '', url: req.url ?? p, ifMatch: header('if-match'), ifNoneMatch: header('if-none-match'), contentType: header('content-type'), body: raw ? JSON.parse(raw) : undefined, auth };
      svc.seamRequests.push(request);
      const answer = svc.seamAnswer(request);
      res.writeHead(answer.status, { 'content-type': answer.contentType ?? 'application/json', ...(answer.etag ? { etag: answer.etag } : {}) });
      return void res.end(answer.body === undefined ? '' : typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    }
    send(404, { error: 'not_found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  svc.port = (server.address() as AddressInfo).port;
  svc.url = `http://127.0.0.1:${svc.port}`;
  svc.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return svc;
}

export async function until(cond: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ---------------------------------------------------------------------- fake plugin manager

/** A bundle as the fake lists it; what is left out is a plugin installed in the profile from where its source says. */
export interface FakeBundle {
  name: string;
  source?: string;
  enabled?: boolean;
  official?: boolean;
  availability?: BundleInfo['availability'];
  installed?: boolean;
  /** The ids of the rows the bundle's patch declares (the settings service names a plugin's section by its row id). */
  rows?: string[];
}

export interface FakePluginManager extends PluginManagerSeam {
  bundles: Map<string, BundleInfo>;
  /** Every install asked, with its options. */
  installs: { spec: string; options: InstallBundleOptions | undefined }[];
  /** Every call, as `method name`. */
  calls: string[];
  /** Package names (or specs) whose install fails as a network failure. */
  failInstall: Set<string>;
  /** Package names (or specs) that install but fail to start: the plugin manager keeps the package and reports the failure at the `enable` stage. */
  failStart: Set<string>;
  /** With hot reload, an installed package is refused (`already-installed`) and a running one can be removed. */
  hmr: boolean;
  /** How long an install's package manager run takes before the profile changes (pnpm's run). */
  installDelayMs: number;
  /** Run once, when the next install starts. */
  beforeInstall: ((spec: string) => void) | null;
  /** The registry an install asks when none is named, and its fallbacks. */
  configured: { registry: string | null; fallbackRegistries: string[] };
  /** The package a Git repository declares, by its address. */
  gitNames: Map<string, string>;
  /** The `allowBuilds` keys an install spec waits for, as pnpm names them when it stops for build scripts; allowed through `approvedBuilds`. */
  buildKeys: Map<string, string[]>;
  /** A plugin installed before the core started. */
  add(bundle: FakeBundle): void;
  /** The plugin manager's update with hot reload: the installed version is removed, the target installed, and the removed one installed again when the target fails. */
  update(name: string, spec: string): Promise<ChangeResult>;
  listen<K extends keyof PluginManagerEvents>(name: K, listener: PluginManagerEvents[K]): () => void;
}

function bundleInfo(b: FakeBundle): BundleInfo {
  const installed = b.installed ?? b.availability !== 'installation';
  return {
    name: b.name,
    official: b.official ?? false,
    availability: b.availability ?? 'profile',
    enabled: b.enabled ?? true,
    installed,
    ...(b.source !== undefined ? { source: b.source } : {}),
    optional: false,
    removable: installed,
    rows: (b.rows ?? []).map((rowId) => ({ rowId, moduleName: b.name })),
    overrides: [],
  };
}

export function fakePluginManager(): FakePluginManager {
  const listeners = new Map<string, Set<(...args: never[]) => void>>();
  const emit = (name: keyof PluginManagerEvents, ...args: unknown[]) => {
    for (const fn of listeners.get(name) ?? []) (fn as (...a: unknown[]) => void)(...args);
  };
  const applied = (stage: ChangeResult['stage'], target: string, extra: Partial<ChangeResult> = {}): ChangeResult => ({ changed: true, application: 'applied', stage, target, ...extra });
  let operations = 0;
  // As the plugin manager's `change`: the operation is reported started, it runs (and announces the change), then it is reported settled.
  const operation = async (reason: PluginChange['reason'], stage: ChangeResult['stage'], target: string, run: () => Promise<ChangeResult>): Promise<ChangeResult> => {
    const facts = { id: `op-${++operations}` as PluginOperationId, reason, stage, target };
    emit('plugin-manager/operation', { ...facts, time: new Date().toISOString(), phase: 'started' } satisfies PluginOperation);
    const result = await run();
    emit('plugin-manager/operation', { ...facts, time: new Date().toISOString(), phase: 'settled', application: result.application, changed: result.changed } satisfies PluginOperation);
    return result;
  };
  const pm: FakePluginManager = {
    bundles: new Map(),
    installs: [],
    calls: [],
    failInstall: new Set(),
    failStart: new Set(),
    hmr: true,
    installDelayMs: 0,
    beforeInstall: null,
    configured: { registry: null, fallbackRegistries: ['https://registry.npmmirror.com/'] },
    gitNames: new Map(),
    buildKeys: new Map(),
    add(bundle) {
      pm.bundles.set(bundle.name, bundleInfo(bundle));
    },
    async update(name, spec) {
      const previous = pm.bundles.get(name);
      const removed = await pm.removeBundle(name);
      if (removed.application === 'failed' || previous?.source === undefined) return removed;
      const result = await pm.installBundle(spec, { enabled: previous.enabled });
      if (result.application !== 'failed') return result;
      if (result.stage === 'enable') await pm.removeBundle(name);
      await pm.installBundle(previous.source, { enabled: previous.enabled });
      return result;
    },
    listen(name, listener) {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set);
      set.add(listener as (...args: never[]) => void);
      return () => void set.delete(listener as (...args: never[]) => void);
    },
    async listBundles() {
      return [...pm.bundles.values()].map((b) => ({ ...b }));
    },
    async registries() {
      return { ...pm.configured, resolved: null };
    },
    installBundle(spec, options) {
      return operation('install', 'install', spec, () => install(spec, options));
    },
    setBundleEnabled(name, enabled) {
      return operation('bundle', 'enable', name, () => setEnabled(name, enabled));
    },
    removeBundle(name) {
      return operation('remove', 'remove', name, () => remove(name));
    },
  };
  /** The build keys allowed in this profile, as `approveBuilds` saves them. */
  const allowedBuilds = new Set<string>();
  const install = async (spec: string, options: InstallBundleOptions | undefined): Promise<ChangeResult> => {
    const hook = pm.beforeInstall;
    pm.beforeInstall = null;
    hook?.(spec);
    pm.calls.push(`installBundle ${spec}`);
    pm.installs.push({ spec, options });
    const hash = spec.indexOf('#');
    const git = hash !== -1;
    const at = spec.indexOf('@', 1);
    const name = git ? pm.gitNames.get(spec.slice(0, hash)) ?? 'unknown-package' : at === -1 ? spec : spec.slice(0, at);
    const registry = options?.registry !== undefined ? options.registry : pm.configured.registry;
    const argv = ['pnpm', 'add', spec, ...(registry === null || git ? [] : [`--registry=${registry}`])];
    if (pm.hmr && pm.bundles.get(name)?.installed) return { changed: false, application: 'failed', stage: 'install', target: spec, error: { code: 'already-installed' } };
    if (pm.installDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, pm.installDelayMs));
    for (const key of options?.approvedBuilds ?? []) allowedBuilds.add(key);
    const waiting = (pm.buildKeys.get(spec) ?? []).filter((key) => !allowedBuilds.has(key));
    if (waiting.length > 0) {
      return {
        changed: false, application: 'failed', stage: 'install', target: spec, error: { code: 'operation-error' }, pendingBuilds: waiting,
        packageResult: { exitCode: 1, output: 'ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED', truncated: false, logPath: '/profile/install.log', kind: 'build-blocked' },
      };
    }
    if (pm.failInstall.has(name) || pm.failInstall.has(spec)) {
      const chunk: PluginInstallLogChunk = { jobId: 'job', argv, cwd: '/profile', stream: 'stderr', text: 'ECONNREFUSED', exitCode: 1 };
      emit('plugin-manager/install-log', chunk);
      return {
        changed: false, application: 'failed', stage: 'install', target: spec, error: { code: 'operation-error' },
        packageResult: { exitCode: 1, output: 'ECONNREFUSED', truncated: false, logPath: '/profile/install.log', kind: 'network' },
      };
    }
    emit('plugin-manager/install-log', { jobId: 'job', argv, cwd: '/profile', stream: 'stdout', text: '', exitCode: 0 } satisfies PluginInstallLogChunk);
    const source = git ? spec : at === -1 ? `${spec}@^1.0.0` : spec;
    const enabled = options?.enabled ?? true;
    pm.bundles.set(name, bundleInfo({ name, source, enabled }));
    emit('plugin-manager/changed', { reason: 'install' });
    if (pm.failStart.has(name) || pm.failStart.has(spec)) return { changed: true, application: 'failed', stage: 'enable', target: name, bundle: name, enabled, error: { code: 'operation-error' } };
    return applied('install', spec, { bundle: name, enabled });
  };
  const setEnabled = async (name: string, enabled: boolean): Promise<ChangeResult> => {
    pm.calls.push(`setBundleEnabled ${name} ${enabled}`);
    const b = pm.bundles.get(name);
    if (!b) return { changed: false, application: 'failed', stage: 'enable', target: name, error: { code: 'unknown-plugin' } };
    pm.bundles.set(name, { ...b, enabled });
    emit('plugin-manager/changed', { reason: 'enable' });
    return applied('enable', name, { enabled });
  };
  const remove = async (name: string): Promise<ChangeResult> => {
    pm.calls.push(`removeBundle ${name}`);
    if (!pm.bundles.get(name)?.removable) return { changed: false, application: 'failed', stage: 'remove', target: name, error: { code: 'not-removable' } };
    if (!pm.hmr) return { changed: false, application: 'failed', stage: 'remove', target: name, error: { code: 'stop-profile' } };
    pm.bundles.delete(name);
    emit('plugin-manager/changed', { reason: 'remove' });
    return applied('remove', name);
  };
  return pm;
}

// ---------------------------------------------------------------------- fake repositories and agency's index

export interface FakeRepo extends RepoReader {
  /** What a commit's package.json declares, by `<location>#<commit>`; a location the plugin manager knows a package name for (`gitNames`) answers that name at 1.0.0 unless this says otherwise. */
  manifests: Map<string, ManifestRead>;
  /** Every read asked, as `<location>#<commit>`. */
  reads: string[];
  /** The address of agency's index; a failing one answers 404. */
  indexUrl: string | null;
  /** How many times agency's index was asked for. */
  indexReads: number;
}

/**
 * Stands in for the repositories and for agency's index. A Git entry reads as the package the fake plugin manager names for its
 * location, unless `manifests` says otherwise; agency's index is the one at `indexUrl` (read through repo-facts' own fetch), which
 * is not readable until a test serves one.
 */
export function fakeRepo(pm?: FakePluginManager): FakeRepo {
  const repo: FakeRepo = {
    manifests: new Map(),
    reads: [],
    indexUrl: null,
    indexReads: 0,
    async manifestAt(location, commit) {
      repo.reads.push(`${location}#${commit}`);
      const named = repo.manifests.get(`${location}#${commit}`);
      if (named !== undefined) return named;
      const name = pm?.gitNames.get(location);
      return name === undefined ? { ok: false, why: 'the repository is not served' } : { ok: true, name, version: '1.0.0' };
    },
    async index(): Promise<AgencyIndex> {
      repo.indexReads++;
      return fetchAgencyIndex(repo.indexUrl ?? 'http://127.0.0.1:9/index.json', { timeoutMs: 2000 });
    },
  };
  return repo;
}

/** An index document of format 1 listing Git repositories: each as `{ name, url, commit }`. */
export function indexDocument(listed: { name: string; url: string; commit: string }[]): unknown {
  return {
    format: 1,
    title: 'Test index',
    plugins: listed.map(({ name, url, commit }) => ({ name, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url, commit } }] })),
  };
}

/** Serve a JSON document on loopback; returns its address and a way to stop. */
export async function serveJson(document: unknown): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(document));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/index.json`,
    close: () => new Promise<void>((resolve) => (server.close(() => resolve()), server.closeAllConnections())),
  };
}
