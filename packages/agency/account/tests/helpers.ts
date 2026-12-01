// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/helpers.ts.
// Changed: `fakeService` and `until` are as written (the service still answers the profile endpoints it always did; this plugin never asks); `fakeCtx` loses the web server, the connection admission and the routes and gains a command table (`register`, and `call`, which is the donor's `request` helper made a command call: it runs a verb's handler with a signal and a `notify` that collects what it sends); `request`, `admittedHeaders`, `COOKIE` and the `.credentials`-less record map are not carried (web). Restore is back: `fakeCtx` takes the profile name (default `default`; the restore specs say `web`, which the donor's fixtures name), `tmpHome(profile)` makes that profile's folder as the donor's did, `snapshotDir` is as written, and `fakeService` gains the one thing the donor's runner did through its real service, `PUT /v1/profile/snapshots` (If-Match against the head, a 412 for a stale one, the id and summary answered). `fakeCtx` also records every credential key the plugin touches (for the assertion that no api key is read). Two regex groups in `fakeService` carry `!`, for the root check's `noUncheckedIndexedAccess`.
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
import { newId } from '../src/contracts-ids.ts';
import type { DeviceCapabilityReport } from '../src/contracts-device.ts';
import type { AuthorizationFlow, AuthorizationInteraction, CredentialRecord, HostContext } from '../src/seams.ts';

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
  /** Run a verb as the command table does: its handler with a signal and a notify. */
  call(name: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<Called>;
  dispose(): Promise<void>;
}

export function fakeCtx(opts: { home: string; profile?: string }): FakeCtx {
  const records = new Map<string, CredentialRecord>();
  const flows = new Map<string, AuthorizationFlow>();
  const commandTable = new Map<string, CommandSpec>();
  const running = new Map<string, AbortController>();
  const touched = new Set<string>();
  const disposers: (() => void)[] = [];
  const lastCommit = new Map<string, number>();
  const ctx: FakeCtx = {
    records,
    flows,
    commandTable,
    touched,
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
      return name === 'profileContext' ? { name: opts.profile ?? 'default', home: opts.home, dir: path.join(opts.home, 'profiles', opts.profile ?? 'default') } : undefined;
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
export function tmpHome(profile?: string): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-account-'));
  homes.push(home);
  if (profile !== undefined) {
    fs.mkdirSync(path.join(home, 'profiles', profile), { recursive: true });
    fs.writeFileSync(path.join(home, 'profiles', profile, 'package.json'), JSON.stringify({ name: `cordis-profile-${profile}`, private: true, dependencies: {}, agency: { profile: { bundles: [] } } }, null, 2) + '\n');
  }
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
  devices: Map<string, { id: string; accountId: string; alias: string; token: string; report: DeviceCapabilityReport; revoked: boolean; lastSnapshotApplied?: string }>;
  snapshots: Map<string, unknown>;
  head: string | null;
  approve(userCode: string): void;
  deny(userCode: string): void;
  revokeAll(): void;
  slowDownOnce: boolean;
  close(): Promise<void>;
}

export async function fakeService(opts: { displayName?: string } = {}): Promise<FakeService> {
  const accountId = newId('acct');
  const codes = new Map<string, { userCode: string; status: 'pending' | 'approved' | 'denied'; token?: string; polls: number }>();
  const tokens = new Set<string>();
  const svc: FakeService = {
    url: '',
    port: 0,
    log: [],
    accountId,
    displayName: opts.displayName ?? 'Ada Fixture',
    devices: new Map(),
    snapshots: new Map(),
    head: null,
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
    const send = (status: number, v: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(v));
    };
    const device = [...svc.devices.values()].find((d) => d.token === auth);
    const authed = auth !== null && tokens.has(auth);
    if (p === '/api/auth/device/code' && req.method === 'POST') {
      if (body.client_id !== 'cordis-host') return send(400, { error: 'invalid_client' });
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
      return send(200, { id: accountId, createdAt: '2026-11-04T22:00:00Z', displayName: svc.displayName, links: [], e2eKeySlot: null });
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
      if (hb[2] === 'heartbeat') {
        if (body.lastSnapshotApplied) d.lastSnapshotApplied = body.lastSnapshotApplied;
        return send(200, { ok: true });
      }
      d.revoked = true;
      tokens.delete(d.token);
      return send(200, { ok: true });
    }
    if (p === '/api/auth/sign-out' && req.method === 'POST') {
      if (auth) tokens.delete(auth);
      return send(200, { success: true });
    }
    if (p === '/v1/profile/head' && req.method === 'GET') {
      if (!authed || device?.revoked) return send(401, { error: device ? 'device_revoked' : 'unauthorized' });
      return send(200, { snapshotId: svc.head });
    }
    const sm = p.match(/^\/v1\/profile\/snapshots\/([^/]+)$/);
    if (sm && req.method === 'GET') {
      if (!authed) return send(401, { error: 'unauthorized' });
      const s = svc.snapshots.get(sm[1]!);
      return s ? send(200, s) : send(404, { error: 'not_found' });
    }
    if (p === '/v1/profile/snapshots' && req.method === 'PUT') {
      if (!authed || device?.revoked) return send(401, { error: device ? 'device_revoked' : 'unauthorized' });
      if (req.headers['if-match'] === undefined) return send(428, { error: 'precondition_required' });
      if (req.headers['if-match'] !== `"${svc.head ?? ''}"` || (body.parentId ?? null) !== svc.head) return send(412, { error: 'precondition_failed' });
      const id = newId('snap');
      const createdAt = '2026-11-04T22:00:00Z';
      svc.snapshots.set(id, { id, accountId, parentId: body.parentId ?? null, manifest: body.manifest, files: body.files, createdByDeviceId: body.createdByDeviceId, createdAt, bytes: JSON.stringify(body.files).length });
      svc.head = id;
      return send(201, { id, parentId: body.parentId ?? null, createdAt, bytes: JSON.stringify(body.files).length, createdByDeviceId: body.createdByDeviceId });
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

/** Every file under dir (relative path -> content key), following no symlinks. */
export function snapshotDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (e.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(p)}`;
      else if (e.isDirectory()) walk(p);
      else out[rel] = fs.readFileSync(p).toString('base64');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
