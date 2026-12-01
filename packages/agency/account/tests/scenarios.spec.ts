// Donors: sync.spec.ts here (the plugin over a fake ctx, the fake service and the fake plugin manager, signed in through the device-code flow), itself from cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/host-plugin.test.ts.
// Changed: new file. Seeded scenarios: two servers on one account, each with its own plugin manager, where people install, remove, update and switch plugins, alone or close together, while the service is down, hangs, is slow, answers 5xx, an HTML page or a 401 that is not its own, and while a core stops at a point of a merge or a write and starts again with its session record whole, written before the record kept names (no `synced`), damaged, or missing (then the server signs in again). After every step the rules are checked: no plugin leaves a machine unless a person removed it there; no entry leaves the account unless a person removed it on the server that wrote; no plugin a person removed is installed again on that server unless a person installed, updated or switched it since, a server joined holding it, or another server's write of a person's install there reached the account after the removal (the two crossed: the one that reaches the account last stands, and these are counted); no credential is ever written; no server is signed out by an answer that is not the service's own. Once the service answers again and each server has started, every server holds what the account lists, the account lists what each server holds (but what a person removed elsewhere), and the heartbeat and a second start write nothing. A generator of its own (mulberry32), seeded per case, so a failing case is replayed by its seed: `-t 'seed 7'`.
import { afterEach, describe, expect, it } from 'vitest';
import { CREDENTIAL_KEY, createPlugin, type AccountHost } from '../src/index.ts';
import type { PluginEntry } from '../src/contracts-plugins.ts';
import type { CredentialRecord } from '../src/seams.ts';
import type { FetchLike } from '../src/service-client.ts';
import { carriesCredentials } from '../src/sync.ts';
import { fakeCtx, fakePluginManager, fakeRepo, fakeService, removeHomes, tmpHome, until, type Fault, type FakeCtx, type FakePluginManager, type FakeService } from './helpers.ts';

const SEEDS = 24;
const STEPS = 30;
/** Short, so a service that never answers costs a step this long rather than the 10 s default. */
const TIMEOUT_MS = 60;

const POOL = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'];
/** ^3.0.0 does not install; ^4.0.0 installs and does not start. */
const SPECS = ['^1.0.0', '^1.0.0', '^2.0.0', '^2.0.0', '^3.0.0', '^4.0.0'];
const TOKENED = 'git+https://example.com/o/tok.git?access_token=abc';
const SHA = '0123456789abcdef0123456789abcdef01234567';

const FAULTS: Record<string, Fault> = {
  down: { drop: true },
  hangs: { hang: true },
  slow: { delayMs: 25 },
  '5xx': { status: 503, body: '{"error":"internal"}', contentType: 'application/json' },
  'an HTML page': { status: 502, body: '<html><body>Bad gateway</body></html>' },
  'a 401 not its own': { status: 401, body: '<html><body>Sign in to the proxy</body></html>' },
};

/** Where a core is stopped: before or after a call to the plugin manager or a request for the list. */
const TRAPS = ['before-install', 'after-install', 'after-remove', 'before-switch', 'before-GET', 'before-PUT', 'after-PUT'] as const;
type Trap = (typeof TRAPS)[number];
type Damage = 'whole' | 'old' | 'damaged' | 'missing';

/** mulberry32. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fastSleep = (_ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, 5);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

interface Core {
  ctx: FakeCtx;
  host: AccountHost;
  alive: boolean;
  inflight: number;
  trap: Trap | null;
  /** Resolves when the core stops: what waits on a stopped core waits on this too. */
  stopped: Promise<void>;
  /** Resolves once the core has read its plugins: a person's command reaches a core that is up. */
  read: Promise<void>;
  stop: () => void;
}

interface Server {
  label: string;
  pm: FakePluginManager;
  core: Core | null;
  record: CredentialRecord | undefined;
  /** The plugins on the machine at the last check. */
  held: Set<string>;
  checked: number;
}

interface PersonEvent {
  seq: number;
  /** When (`performance.now()`), to compare with when a write reached the service. */
  at: number;
  server: string;
  kind: 'install' | 'remove' | 'switch' | 'update' | 'joined';
  name: string;
  /** A removal the server could not know of any more: its record lost the names, or the record itself. */
  forgotten?: true;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean();
  removeHomes();
});

async function scenario(seed: number): Promise<{ failures: string[]; trace: string[]; differ: number; crossings: number }> {
  const random = generator(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
  const chance = (p: number) => random() < p;
  const svc: FakeService = await fakeService();
  const trace: string[] = [];
  const failures: string[] = [];
  const events: PersonEvent[] = [];
  const owner = new Map<string, string>();
  const actions: Promise<unknown>[] = [];
  let seq = 0;
  let checkedPuts = 0;
  let crossings = 0;
  const fail = (message: string) => {
    if (!failures.includes(message)) failures.push(message);
    trace.push(`  !! ${message}`);
  };

  const servers: Server[] = ['A', 'B'].map((label) => {
    const pm = fakePluginManager();
    pm.installDelayMs = 2;
    pm.gitNames.set(TOKENED, 'tok');
    for (const name of POOL) {
      pm.failInstall.add(`${name}@^3.0.0`);
      pm.failStart.add(`${name}@^4.0.0`);
    }
    return { label, pm, core: null, record: undefined, held: new Set<string>(), checked: 0 };
  });
  cleanups.push(async () => {
    for (const s of servers) s.core?.stop();
    await svc.close();
  });
  const installed = (s: Server) => new Set([...s.pm.bundles.values()].filter((b) => b.installed).map((b) => b.name));
  const nameOf = (spec: string) => (spec.includes('#') ? 'tok' : spec.slice(0, spec.indexOf('@', 1) === -1 ? spec.length : spec.indexOf('@', 1)));
  const guard = <T>(c: Core, p: Promise<T>): Promise<T | void> => Promise.race([p, c.stopped]);

  const ownerOf = (auth: string | null): string | undefined => {
    for (const s of servers) {
      for (const record of [s.record, s.core?.ctx.records.get(CREDENTIAL_KEY)]) {
        const token = record?.kind === 'grant' ? (record.payload as { sessionToken?: string }).sessionToken : undefined;
        if (token !== undefined) owner.set(token, s.label);
      }
    }
    return owner.get(auth ?? '');
  };

  /**
   * The rule: a plugin a person removed on a server is installed there again only after a person's own act on it, or a server
   * joining with it; or when another server's write, reaching the account after the removal, added it back from a person's
   * install there (an install and a removal that cross: the one that reaches the account last stands).
   */
  const mayInstall = (s: Server, name: string): string | null => {
    const removal = events.findLast((e) => e.server === s.label && e.kind === 'remove' && e.name === name);
    if (removal === undefined || removal.forgotten) return null;
    if (events.some((e) => e.seq > removal.seq && e.name === name && e.kind !== 'remove')) return null;
    const crossed = svc.puts.find((put) => {
      if (put.status !== 200 || put.before === undefined || put.at < removal.at || put.before.includes(name)) return false;
      if (!((put.body as { plugins?: PluginEntry[] }).plugins ?? []).some((entry) => entry.name === name)) return false;
      const writer = ownerOf(put.auth);
      return writer !== s.label && events.some((e) => e.server === writer && e.name === name && e.kind !== 'remove' && e.at < put.at);
    });
    if (crossed !== undefined) {
      trace.push(`  (${name}: removed on ${s.label}, then added back by ${ownerOf(crossed.auth)}'s write of an install made there: they crossed)`);
      crossings++;
      return null;
    }
    return `${s.label} installed ${name} again, which a person removed there (event ${removal.seq})`;
  };

  const stop = (s: Server, why: string) => {
    const c = s.core;
    if (c === null || !c.alive) return;
    s.record = c.ctx.records.get(CREDENTIAL_KEY);
    s.core = null;
    c.stop();
    trace.push(`${s.label}: the core stops (${why})`);
  };

  const boot = async (s: Server, damage: Damage, trap: Trap | null = null): Promise<void> => {
    const record = s.record === undefined || damage === 'missing' ? undefined : (JSON.parse(JSON.stringify(s.record)) as CredentialRecord);
    const payload = record?.kind === 'grant' ? (record.payload as Record<string, unknown>) : undefined;
    if (payload !== undefined) {
      if (damage === 'old') delete payload.synced;
      if (damage === 'damaged') Object.assign(payload, { displayName: 'x'.repeat(300), deviceId: 'not-a-device', synced: chance(0.5) ? payload.synced : 7 });
    }
    // A server that cannot know what it removed (its record lost the names, or the record) is not held to removals of
    // names the account still lists; it joins with what it holds, as at a sign-in.
    if (payload === undefined || damage === 'old' || (damage === 'damaged' && !Array.isArray(payload.synced))) {
      const listed = new Set(svc.plugins.plugins.map((entry) => entry.name));
      for (const e of events) if (e.server === s.label && e.kind === 'remove' && listed.has(e.name) && !e.forgotten) e.forgotten = true;
      for (const name of installed(s)) events.push({ seq: ++seq, at: performance.now(), server: s.label, kind: 'joined', name });
    }
    let stopCore!: () => void;
    let readOnce!: () => void;
    const core: Core = {
      alive: true, inflight: 0, trap, stopped: new Promise<void>((resolve) => (stopCore = resolve)), read: new Promise<void>((resolve) => (readOnce = resolve)),
      stop: () => undefined, ctx: null as never, host: null as never,
    };
    const pm = Object.create(s.pm) as FakePluginManager;
    const sprung = (point: string): boolean => {
      if (core.trap !== point) return false;
      stop(s, `at ${point}`);
      return true;
    };
    const gate = async <T>(op: 'install' | 'remove' | 'switch', target: string, run: () => Promise<T>): Promise<T> => {
      if (!core.alive) return never();
      seq++;
      if (op === 'install') {
        const wrong = mayInstall(s, nameOf(target));
        if (wrong !== null) fail(wrong);
      }
      trace.push(`${s.label}: sync ${op} ${target}`);
      if (sprung(`before-${op}`)) return never();
      const out = await run();
      if (sprung(`after-${op}`) || !core.alive) return never();
      return out;
    };
    pm.installBundle = (spec, options) => gate('install', spec, () => s.pm.installBundle(spec, options));
    pm.removeBundle = (name) => gate('remove', name, () => s.pm.removeBundle(name));
    pm.setBundleEnabled = (name, enabled) => gate('switch', name, () => s.pm.setBundleEnabled(name, enabled));
    pm.listBundles = () => (core.alive ? s.pm.listBundles().finally(readOnce) : never());
    const through: FetchLike = async (url, init) => {
      if (!core.alive) return never();
      const plugins = url.endsWith('/v1/plugins');
      if (plugins && sprung(`before-${init?.method ?? 'GET'}`)) return never();
      core.inflight++;
      try {
        const res = await fetch(url, init);
        const body = await res.text();
        if ((plugins && sprung(`after-${init?.method ?? 'GET'}`)) || !core.alive) return never();
        return new Response(body, { status: res.status, headers: res.headers });
      } finally {
        core.inflight--;
      }
    };
    const ctx = fakeCtx({ home: tmpHome(), pluginManager: pm });
    if (record !== undefined) ctx.records.set(CREDENTIAL_KEY, record);
    let host!: AccountHost;
    core.ctx = ctx;
    core.stop = () => {
      core.alive = false;
      stopCore();
      void ctx.dispose();
    };
    s.core = core;
    trace.push(`${s.label}: the core starts (record ${damage}${trap ? `, stops ${trap}` : ''})`);
    createPlugin({ repo: fakeRepo(pm), sleep: fastSleep, fetch: through, onHost: (h) => (host = h), serviceUrl: svc.url })(ctx, { heartbeatMs: 0, hostVersion: '0.1.0', requestTimeoutMs: TIMEOUT_MS });
    core.host = host;
    if (record !== undefined) return;
    // No record: signed out. The person signs in again, while the service answers.
    const fault = svc.fault;
    svc.fault = null;
    const ended = guard(core, ctx.call('login'));
    await guard(core, until(() => !core.alive || host.state.signin !== null));
    if (core.alive) svc.approve(host.state.signin!.userCode);
    await ended;
    await quiesce();
    svc.fault = fault;
  };

  async function quiesce(): Promise<void> {
    let calm = 0;
    let seen = -1;
    for (let round = 0; round < 2000; round++) {
      await Promise.allSettled(actions.splice(0));
      await pause(2);
      for (const s of servers) if (s.core?.alive) await guard(s.core, s.core.host.sync.settled());
      const busy = actions.length > 0 || servers.some((s) => s.core?.alive && s.core.inflight > 0);
      if (!busy && svc.log.length === seen) {
        if (++calm >= 3) return;
      } else calm = 0;
      seen = svc.log.length;
    }
    throw new Error('the scenario never went quiet');
  }

  /** One thing a person does on a server, through its plugin manager; the event is kept when it took. */
  const act = (s: Server): Promise<unknown> => {
    // The plugin manager is the core's: nothing is changed through it while the core is stopped.
    if (!s.core?.alive) return Promise.resolve();
    const here = [...installed(s)];
    const absent = [...POOL, 'tok'].filter((name) => !here.includes(name));
    const kind = here.length === 0 ? 'install' : absent.length === 0 ? pick(['remove', 'switch', 'update'] as const) : pick(['install', 'install', 'remove', 'switch', 'update'] as const);
    const pm = s.pm;
    if (kind === 'install') {
      const name = pick(absent);
      const spec = name === 'tok' ? `${TOKENED}#${SHA}` : `${name}@${pick(SPECS)}`;
      trace.push(`${s.label}: a person installs ${spec}`);
      return pm.installBundle(spec).then((result) => {
        if (result.application !== 'failed' || result.stage === 'enable') events.push({ seq: ++seq, at: performance.now(), server: s.label, kind, name });
      });
    }
    const name = pick(here);
    if (kind === 'remove') {
      trace.push(`${s.label}: a person removes ${name}`);
      events.push({ seq: ++seq, at: performance.now(), server: s.label, kind, name });
      return pm.removeBundle(name);
    }
    if (kind === 'switch' || name === 'tok') {
      const enabled = !pm.bundles.get(name)!.enabled;
      trace.push(`${s.label}: a person switches ${name} ${enabled ? 'on' : 'off'}`);
      return pm.setBundleEnabled(name, enabled).then(() => events.push({ seq: ++seq, at: performance.now(), server: s.label, kind: 'switch', name }));
    }
    const spec = pick(SPECS.filter((v) => `${name}@${v}` !== pm.bundles.get(name)!.source));
    trace.push(`${s.label}: a person updates ${name} to ${spec}`);
    return pm.update(name, `${name}@${spec}`).then((result) => {
      if (result.application !== 'failed') events.push({ seq: ++seq, at: performance.now(), server: s.label, kind: 'update', name });
    });
  };

  const alive = () => servers.filter((s) => s.core?.alive);
  const beat = async (s: Server) => {
    if (!s.core?.alive) return;
    trace.push(`${s.label}: heartbeat`);
    await guard(s.core, s.core.host.beat());
  };

  const check = async () => {
    ownerOf(null);
    for (const s of servers) {
      const c = s.core;
      if (c?.alive) {
        if (c.host.state.state === 'signed-out') fail(`${s.label} was signed out (last error: ${c.host.state.lastError?.message ?? 'none'})`);
      }
      const now = installed(s);
      for (const name of s.held) {
        if (now.has(name)) continue;
        if (events.some((e) => e.seq > s.checked && e.server === s.label && e.kind === 'remove' && e.name === name)) continue;
        fail(`${name} left ${s.label}, where no person removed it`);
      }
      s.held = now;
      s.checked = seq;
    }
    for (const put of svc.puts.slice(checkedPuts)) {
      const sent = (put.body as { plugins?: PluginEntry[] }).plugins ?? [];
      trace.push(`  ${owner.get(put.auth ?? '') ?? '?'} wrote ${put.ifMatch}: ${put.status} [${sent.map((entry) => `${entry.name}@${entry.spec}${entry.enabled ? '' : ' off'}`).join(', ')}]`);
      for (const entry of sent) if (carriesCredentials(entry.spec) || (entry.location !== null && carriesCredentials(entry.location))) fail(`a credential was written: ${entry.name}`);
      if (JSON.stringify(put.body).includes('access_token')) fail('a credential was written');
      if (put.status !== 200 || put.before === undefined) continue;
      const writer = owner.get(put.auth ?? '') ?? 'an unknown writer';
      const after = new Set(sent.map((entry) => entry.name));
      for (const name of put.before) {
        if (after.has(name)) continue;
        if (events.some((e) => e.server === writer && e.kind === 'remove' && e.name === name)) continue;
        fail(`${name} left the account, written by ${writer}, where no person removed it`);
      }
    }
    checkedPuts = svc.puts.length;
  };

  for (const s of servers) await boot(s, 'missing');
  await quiesce();
  await check();

  for (let step = 0; step < STEPS; step++) {
    const kind = pick(['act', 'act', 'act', 'close', 'both', 'beat', 'fault', 'fault', 'stop', 'stop', 'during-start'] as const);
    const live = alive();
    if (live.length === 0) break;
    const s = pick(live);
    if (kind === 'act') await act(s);
    if (kind === 'close') {
      // Two changes close together on one server.
      actions.push(act(s));
      actions.push(act(s));
    }
    if (kind === 'both') {
      // A change on each server at once: one of the writes meets a 412.
      for (const each of live) actions.push(act(each));
    }
    if (kind === 'beat') await beat(s);
    if (kind === 'fault') {
      const which = pick(Object.keys(FAULTS));
      const scope = pick(['every request', 'the list', 'writes'] as const);
      trace.push(`the service ${which} (${scope})`);
      const fault = FAULTS[which]!;
      svc.fault = (method, path) => (scope === 'every request' || (path === '/v1/plugins' && (scope === 'the list' || method === 'PUT')) ? fault : null);
      for (let n = 1 + Math.floor(random() * 3); n > 0; n--) {
        const target = pick(servers);
        if (chance(0.7)) actions.push(act(target));
        else actions.push(beat(target));
      }
      await quiesce();
      svc.fault = null;
      trace.push('the service answers again');
      if (chance(0.5)) for (const each of alive()) await beat(each);
    }
    if (kind === 'stop') {
      const how = pick(['quiet', 'at once', ...TRAPS.filter((t) => t.endsWith('PUT'))] as const);
      if (how === 'quiet') {
        await quiesce();
        stop(s, 'quiet');
      } else if (how === 'at once') {
        actions.push(act(s));
        stop(s, 'at once, a change just made');
      } else {
        s.core!.trap = how;
        actions.push(act(s));
        await quiesce();
        stop(s, 'quiet, the trap not sprung');
      }
    }
    if (kind === 'during-start') {
      // The core stops, and starts again: at a point of its merge, or while a person changes a plugin.
      await quiesce();
      stop(s, 'to start again');
      const trap = chance(0.6) ? pick(TRAPS) : null;
      await boot(s, pick(['whole', 'whole', 'old', 'damaged'] as const), trap);
      const c = s.core;
      if (trap === null && c?.alive) actions.push(guard(c, c.read).then(() => act(s)));
    }
    await quiesce();
    // A server whose core stopped starts again, with its record as it was left, or old, damaged or missing.
    for (const each of servers) {
      if (each.core === null) await boot(each, pick(['whole', 'whole', 'whole', 'old', 'damaged', 'missing'] as const));
    }
    await quiesce();
    await check();
  }

  // Quiet: the service answers, and each server starts with its record whole, in turn.
  svc.fault = null;
  svc.beforePut = null;
  trace.push('-- quiet');
  for (const s of [...servers, ...servers]) {
    await quiesce();
    stop(s, 'quiet');
    await boot(s, 'whole');
    await quiesce();
  }
  await check();
  const account = new Set(svc.plugins.plugins.map((entry) => entry.name));
  let differ = 0;
  for (const s of servers) {
    const view = s.core!.host.state.plugins;
    const failed = new Set(view?.failed.map((f) => f.name));
    const left = new Set(view?.notListed.map((f) => f.name));
    const here = installed(s);
    for (const name of account) if (!here.has(name) && !failed.has(name)) fail(`${s.label} does not hold ${name}, which the account lists`);
    for (const name of here) {
      if (account.has(name) || left.has(name)) continue;
      if (events.some((e) => e.server !== s.label && e.kind === 'remove' && e.name === name)) continue;
      fail(`${s.label} holds ${name}, which the account does not list and no person removed elsewhere`);
    }
    for (const entry of svc.plugins.plugins) {
      const b = s.pm.bundles.get(entry.name);
      if (b !== undefined && (b.source !== `${entry.name}@${entry.spec}` || b.enabled !== entry.enabled)) differ++;
    }
  }
  // No write without a change: the heartbeat writes nothing, and nor does a second start of the same server.
  const writes = svc.puts.length;
  for (const s of servers) await beat(s);
  await quiesce();
  if (svc.puts.length !== writes) fail(`the heartbeat wrote the list ${svc.puts.length - writes} time(s) with nothing changed`);
  for (const s of servers) {
    stop(s, 'quiet');
    await boot(s, 'whole');
    await quiesce();
    const once = svc.puts.length;
    stop(s, 'quiet');
    await boot(s, 'whole');
    await quiesce();
    if (svc.puts.length !== once) fail(`${s.label} wrote the list at a second start with nothing changed`);
  }
  await check();
  return { failures, trace, differ, crossings };
}

describe('scenarios: two servers, people changing plugins, the service failing, the core stopping, the record damaged', () => {
  let differ = 0;
  let crossings = 0;
  it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))('seed %i', async (seed) => {
    const result = await scenario(seed);
    differ += result.differ;
    crossings += result.crossings;
    expect(result.failures, result.trace.join('\n')).toEqual([]);
  }, 60_000);

  it('what the rules leave open is counted: entries whose version or on/off state differs once quiet, and an install and a removal that crossed', () => {
    console.log(`scenarios over ${SEEDS} seeds: ${differ} entries where a server's version or on/off state differs from the account's once quiet (this server wins at start); ${crossings} install(s) of a plugin a person removed, after another server's install of it reached the account later (they crossed)`);
  });
});
