// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/host.ts.
// Changed: `accountState`, `accountStateOrNull`, `explain` and the account-state/v1 imports left out (browser-extension seam); `HostEvent` is the donor's two kinds, but `broadcast` sends the host state, not the account-state projection; the restore engine, `restoreEvents`, the restore and start-reconcile parts, `discardStaged` and `removeLocal` at sign-out, `signOut(mode)`, `refreshPending`, `recordApplied`, `requireSession` and the restore state are as written, with `dshHome` as `agencyHome`, the `dsh` option as `agency` and the `InjectionPoint` import from `./core/generations.ts`; new: `captureProfile` (the donor's runner step 9, `packages/demo/src/journey.ts` 457-466, moved into the host so a verb can call it: it reads the four following files with `createSnapshot` and sends them with `ServiceClient.putSnapshot`); two comments name the verb where the donor named the host page; `isCurrentSession` and the helpers after the class (`FlowEnd`, `absolute`, `safePlatform`) are as written.
// AccountHost: the plugin's state machine. Owns the credential record, the device-code flow,
// the heartbeat and the state fan-out. The verbs call into it; it never reads
// HOME, and it makes no outbound request unless a credential record exists or a person starts
// "Sign in on this device".
import type { DeviceCapabilityReport } from './contracts-device.ts';
import type { RestoreEvent } from './contracts-restore-events.ts';
import type { Platform } from './contracts-capabilities.ts';
import type { HostPluginConfig } from './config.ts';
import { declareCapabilities, toPlatform } from './platform-capabilities.ts';
import type { InjectionPoint } from './core/generations.ts';
import path from 'node:path';
import { createSnapshot } from './core/snapshot.ts';
import { measureCapabilitiesFromProcess } from './platform-process.ts';
import { RestoreEngine, type InstallRunner } from './restore.ts';
import type { AuthorizationSeam, AuthorizationSession, CredentialsSeam } from './seams.ts';
import { type FetchLike, ServiceClient, ServiceError } from './service-client.ts';
import {
  CREDENTIAL_KEY,
  type HostState,
  SessionPayload,
  initialState,
  isoSeconds,
  safeDisplayName,
  stateError,
} from './state.ts';

/** The deepseek-harness commit agency is lifted from (VENDORED.md): the `dsh.commit` of every manifest this host captures. The repository is fixed by the manifest schema. */
const DSH_PIN = '841f76d3c51966375ebed9b25512ebce4ac02079';

export interface AccountHostOptions {
  config: HostPluginConfig;
  credentials: CredentialsSeam;
  authorization: AuthorizationSeam;
  agencyHome: string;
  profile: string;
  hostVersion: string;
  /** How to run agency for the frozen install. */
  agency: { command: string; args: string[] };
  /** Set when the plugin cannot run (bad settings, unsupported platform): every state answer is 503. */
  misconfigured?: string | null;
  fetch?: FetchLike;
  runInstall?: InstallRunner;
  now?: () => Date;
  /** Capability report source (tests inject; default measures this process or declares `config.declarePlatform`). */
  capabilityReport?: () => DeviceCapabilityReport;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export type HostEvent = { kind: 'restore'; event: RestoreEvent } | { kind: 'state'; state: HostState };
type SigninStartResult = { ok: true; userCode: string; verificationUri: string; verificationUriComplete: string; expiresIn: number } | { ok: false; error: string };

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

export class AccountHost {
  readonly opts: AccountHostOptions;
  readonly service: ServiceClient;
  readonly platform: Platform;
  readonly restore: RestoreEngine;
  /** Bounded history of this run's restore events. */
  readonly restoreEvents: RestoreEvent[] = [];
  private s: HostState;
  private session: SessionPayload | null = null;
  private report: DeviceCapabilityReport | null = null;
  private listeners = new Set<(e: HostEvent) => void>();
  private signinAbort: AbortController | null = null;
  private signinReady: { resolve: () => void; reject: (e: unknown) => void } | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private sessionEpoch = 0;
  private sessionReset: Promise<void> | null = null;
  private signingOut = false;
  private signoutTask: Promise<{ ok: true; serviceRevoked: boolean; profileReset: boolean }> | null = null;
  private credentialWrite: Promise<unknown> = Promise.resolve();
  private startingSignIn: Promise<SigninStartResult> | null = null;

  constructor(opts: AccountHostOptions) {
    this.opts = opts;
    const now = opts.now ?? (() => new Date());
    this.s = initialState(now());
    this.platform = opts.config.declarePlatform ?? safePlatform();
    this.restore = new RestoreEngine({
      agencyHome: opts.agencyHome,
      profile: opts.profile,
      agencyCommand: opts.agency.command,
      agencyArgs: opts.agency.args,
      registryUrl: opts.config.registryUrl,
      registryScope: opts.config.registryScope,
      runInstall: opts.runInstall,
      onEvent: (e) => {
        this.restoreEvents.push(e);
        if (this.restoreEvents.length > 100) this.restoreEvents.shift();
        this.broadcast({ kind: 'restore', event: e });
      },
      now: opts.now,
    });
    this.service = new ServiceClient({
      baseUrl: opts.config.serviceUrl,
      // Resolved per call so a spy installed on globalThis.fetch sees every request.
      fetch: opts.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      timeoutMs: opts.config.requestTimeoutMs,
      clientId: opts.config.clientId,
    });
  }

  private now(): Date {
    return (this.opts.now ?? (() => new Date()))();
  }

  // ------------------------------------------------------------------ state

  get state(): HostState {
    return this.s;
  }

  private set(patch: Partial<HostState>): void {
    this.s = { ...this.s, ...patch, updatedAt: isoSeconds(this.now()) };
    this.broadcast({ kind: 'state', state: this.s });
  }

  subscribe(fn: (e: HostEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private broadcast(e: HostEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        /* a broken listener never breaks the host */
      }
    }
  }

  capabilityReport(): DeviceCapabilityReport {
    if (this.report) return this.report;
    if (this.opts.capabilityReport) this.report = this.opts.capabilityReport();
    else if (this.opts.config.declarePlatform)
      this.report = declareCapabilities(this.opts.config.declarePlatform, { dshVersion: this.opts.hostVersion, nodeVersion: process.version, now: this.opts.now });
    else this.report = measureCapabilitiesFromProcess({ dshVersion: this.opts.hostVersion, now: this.opts.now });
    return this.report;
  }

  // ------------------------------------------------------------------ start / stop

  /** Activation: read the record (no network if absent), recover an interrupted restore. */
  async start(): Promise<void> {
    if (this.opts.misconfigured) return;
    const epoch = this.sessionEpoch;
    const current = () => !this.disposed && !this.signingOut && !this.sessionReset && this.sessionEpoch === epoch;
    await this.restore.recoverOnStart();
    if (!current()) return;
    const rec = await this.opts.credentials.readRecord(CREDENTIAL_KEY).catch(() => undefined);
    if (!current()) return;
    const parsed = rec && rec.kind === 'grant' ? SessionPayload.safeParse(rec.payload) : null;
    if (!parsed || !parsed.success) return; // unsigned: nothing else happens, nothing goes out
    let payload = parsed.data;
    const snapshotId = await this.restore.activeSnapshotId(payload.accountId);
    if (!current()) return;
    if (snapshotId && snapshotId !== payload.lastSnapshotApplied) {
      const next = { ...payload, lastSnapshotApplied: snapshotId };
      let committed = false;
      // A crash can commit the profile before recordApplied(). Persist its durable marker
      // before publishing state or sending a heartbeat, without resurrecting a removed grant.
      this.credentialWrite = this.opts.credentials.modifyRecord(CREDENTIAL_KEY, async (record) => {
        const saved = record?.kind === 'grant' ? SessionPayload.safeParse(record.payload) : null;
        if (!current() || !saved?.success || saved.data.sessionToken !== payload.sessionToken || saved.data.accountId !== payload.accountId) return undefined;
        committed = true;
        return { kind: 'grant', payload: next };
      });
      await this.credentialWrite;
      if (!current() || !committed) return;
      payload = next;
    }
    this.adopt(payload);
    if (!payload.deviceId) await this.registerDevice().catch(() => undefined);
    else await this.beat();
    this.startHeartbeat();
  }

  dispose(): void {
    this.disposed = true;
    this.stopHeartbeat();
    this.signinAbort?.abort(new Error('disposed'));
    this.listeners.clear();
  }

  private adopt(p: SessionPayload): void {
    if (this.session?.sessionToken !== p.sessionToken) this.sessionEpoch++;
    this.session = p;
    this.set({
      state: p.deviceId ? 'device-registered' : 'signed-in',
      account: { id: p.accountId, displayName: p.displayName },
      device: p.deviceId && p.alias ? { id: p.deviceId, label: p.alias, platform: p.platform } : null,
      lastError: null,
      signin: null,
      lastSnapshotApplied: p.lastSnapshotApplied,
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.opts.config.heartbeatMs <= 0 || this.disposed) return;
    this.heartbeatTimer = setInterval(() => void this.beat(), this.opts.config.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  /** One heartbeat. 401 device_revoked signs this host out with lastError revoked. */
  async beat(): Promise<void> {
    const p = this.session;
    if (!p || !p.deviceId) return;
    const epoch = this.sessionEpoch;
    try {
      await this.service.heartbeat(p.sessionToken, p.deviceId, p.lastSnapshotApplied);
      if (this.isCurrentSession(p, epoch) && this.s.state === 'error') this.adopt(p);
    } catch (e) {
      if (this.isCurrentSession(p, epoch)) await this.onServiceError(e);
    }
  }

  private async onServiceError(e: unknown): Promise<void> {
    if (e instanceof ServiceError && (e.revoked || e.status === 401)) {
      await this.localSignOut();
      this.set({ lastError: stateError('revoked') });
      return;
    }
    if (this.session) this.set({ state: 'error', lastError: stateError(e instanceof ServiceError && e.kind === 'unreachable' ? 'service-unreachable' : 'unknown') });
  }

  // ------------------------------------------------------------------ sign-in (authorization flow)

  /** The flow registered with ctx.authorization: RFC 8628 against the service, then device registration. */
  readonly flow = {
    key: CREDENTIAL_KEY,
    label: 'Agency account',
    methods: [{ id: 'device-code', label: 'Sign in on this device' }] as const,
    run: (session: AuthorizationSession) => this.runDeviceFlow(session),
  };

  private async runDeviceFlow(session: AuthorizationSession): Promise<void> {
    if (this.session) throw new Error('already signed in');
    const signal = session.signal;
    this.signinAbort = new AbortController();
    const all = AbortSignal.any([signal, this.signinAbort.signal]);
    const epoch = this.sessionEpoch;
    const sleep = this.opts.sleep ?? defaultSleep;
    this.set({ state: 'signing-in', account: null, device: null, lastError: null, signin: null });
    try {
      const code = await this.service.deviceCode(all);
      const expiresAt = this.now().getTime() + code.expires_in * 1000;
      const complete = code.verification_uri_complete ?? `${code.verification_uri}?user_code=${encodeURIComponent(code.user_code)}`;
      const verificationUri = absolute(code.verification_uri, this.opts.config.serviceUrl);
      const verificationUriComplete = absolute(complete, this.opts.config.serviceUrl);
      this.set({ signin: { userCode: code.user_code, verificationUri, verificationUriComplete, expiresAt: new Date(expiresAt).toISOString() } });
      session.notify({ message: 'Open the account page and enter this code to sign in on this device.', url: verificationUriComplete, code: code.user_code });
      this.signinReady?.resolve();
      let interval = Math.max(1, code.interval ?? 5) * 1000;
      let token: string | null = null;
      while (!token) {
        await sleep(interval, all);
        if (this.now().getTime() >= expiresAt) throw new FlowEnd('code-expired');
        const r = await this.service.deviceToken(code.device_code, all);
        if (r.status === 'token') token = r.sessionToken;
        else if (r.status === 'slow_down') interval += 5000;
        else if (r.status === 'access_denied') throw new FlowEnd('denied');
        else if (r.status === 'expired_token') throw new FlowEnd('code-expired');
      }
      const me = await this.service.me(token, all);
      all.throwIfAborted();
      const payload: SessionPayload = SessionPayload.parse({
        schema: 'cordis-accounts/session/1',
        sessionToken: token,
        accountId: me.id,
        displayName: safeDisplayName(me.displayName, me.id),
        deviceId: null,
        alias: null,
        platform: this.platform,
        lastSnapshotApplied: null,
        since: isoSeconds(this.now()),
      });
      // The flow commits through ctx.credentials before resolving (NOT_COMMITTED otherwise).
      this.credentialWrite = this.opts.credentials.modifyRecord(CREDENTIAL_KEY, async () => !all.aborted && this.sessionEpoch === epoch ? { kind: 'grant', payload } : undefined);
      await this.credentialWrite;
      all.throwIfAborted();
      if (this.sessionEpoch !== epoch) throw new Error('session changed during sign-in');
      this.adopt(payload);
      await this.registerDevice();
      this.startHeartbeat();
    } catch (e) {
      this.signinReady?.reject(e);
      if (!this.session) {
        if (e instanceof FlowEnd && e.reason === 'denied') this.set({ state: 'signed-out', signin: null, lastError: stateError('denied') });
        else if (e instanceof FlowEnd) this.set({ state: 'error', signin: null, lastError: stateError('code-expired') });
        else if (all.aborted) this.set({ state: 'signed-out', signin: null, lastError: null });
        else this.set({ state: 'error', signin: null, lastError: stateError(e instanceof ServiceError && e.kind === 'unreachable' ? 'service-unreachable' : 'unknown') });
      }
      throw e;
    } finally {
      this.signinAbort = null;
      this.signinReady = null;
    }
  }

  /** POST /v1/devices/register with the capability report; on success the record gains the device. */
  private async registerDevice(): Promise<void> {
    const p = this.session;
    if (!p) return;
    const epoch = this.sessionEpoch;
    try {
      const device = await this.service.registerDevice(p.sessionToken, this.capabilityReport());
      if (!this.isCurrentSession(p, epoch)) return;
      if (device.accountId !== p.accountId) throw new ServiceError('invalid', 200, 'device.account-mismatch');
      const next: SessionPayload = { ...p, deviceId: device.id, alias: device.alias };
      this.credentialWrite = this.opts.credentials.modifyRecord(CREDENTIAL_KEY, async () => this.isCurrentSession(p, epoch) ? { kind: 'grant', payload: next } : undefined);
      await this.credentialWrite;
      if (!this.isCurrentSession(p, epoch)) return;
      this.adopt(next);
    } catch (e) {
      if (this.isCurrentSession(p, epoch)) await this.onServiceError(e);
    }
  }

  /** signin.start (the donor's name for the web action; here the `login` verb): begins an attempt and answers once the code is known. */
  startSignIn(): Promise<SigninStartResult> {
    // Share the initial request before a user code exists. A second caller must not replace
    // the resolver the active authorization flow will notify.
    if (this.startingSignIn) return this.startingSignIn;
    const task = this.startSignInOnce();
    this.startingSignIn = task;
    void task.finally(() => { if (this.startingSignIn === task) this.startingSignIn = null; }).catch(() => undefined);
    return task;
  }

  private async startSignInOnce(): Promise<SigninStartResult> {
    if (this.opts.misconfigured) return { ok: false, error: 'host-misconfigured' };
    if (this.signingOut || this.sessionReset) return { ok: false, error: 'signout-in-progress' };
    if (this.session) return { ok: false, error: 'already-signed-in' };
    if (this.s.state === 'signing-in' && this.s.signin) return { ok: true, ...this.signinView() };
    const ready = new Promise<void>((resolve, reject) => (this.signinReady = { resolve, reject }));
    const attempt = this.opts.authorization.begin({
      key: CREDENTIAL_KEY,
      interaction: {
        notify: () => undefined, // the `login` verb reads the URL from the state it watches
        prompt: () => Promise.reject(Object.assign(new Error('declined'), { name: 'AuthorizationDeclinedError' })),
      },
    });
    attempt.catch(() => undefined);
    try {
      await Promise.race([ready, attempt.then(() => undefined)]);
    } catch (e) {
      return { ok: false, error: e instanceof ServiceError && e.kind === 'unreachable' ? 'service-unreachable' : 'signin-failed' };
    }
    if (!this.s.signin) return { ok: false, error: 'signin-failed' };
    return { ok: true, ...this.signinView() };
  }

  private signinView() {
    const s = this.s.signin!;
    return {
      userCode: s.userCode,
      verificationUri: s.verificationUri,
      verificationUriComplete: s.verificationUriComplete,
      expiresIn: Math.max(0, Math.round((Date.parse(s.expiresAt) - this.now().getTime()) / 1000)),
    };
  }

  cancelSignIn(): void {
    this.opts.authorization.cancel(CREDENTIAL_KEY);
    this.signinAbort?.abort(new Error('cancelled'));
  }

  // ------------------------------------------------------------------ sign-out

  private localSignOut(): Promise<void> {
    if (this.sessionReset) return this.sessionReset;
    this.stopHeartbeat();
    this.sessionEpoch++;
    this.session = null;
    this.restoreEvents.length = 0;
    this.set({ state: 'signed-out', account: null, device: null, lastError: null, signin: null, pendingRestore: false });
    // Invalidation is synchronous, and reset does not finish while an install/commit or a
    // credential write from the old sign-in can still complete. Kept local setup is untouched.
    const discarded = this.restore.discardStaged();
    const reset = (async () => {
      await discarded;
      await this.credentialWrite.catch(() => undefined);
      await this.opts.credentials.deleteRecord(CREDENTIAL_KEY);
      this.restoreEvents.length = 0;
      this.set({ lastSnapshotApplied: null });
    })();
    this.sessionReset = reset;
    void reset.finally(() => { if (this.sessionReset === reset) this.sessionReset = null; }).catch(() => undefined);
    return reset;
  }

  /**
   * keep: revoke this device (and its session) at the service, delete the record, leave the profile.
   * remove: also take account-owned setup off this machine (RestoreEngine.removeLocal).
   * Upstream "nothing revokes", so the service call is ours; a service failure never blocks local sign-out.
   */
  async signOut(mode: 'keep' | 'remove' = 'keep'): Promise<{ ok: true; serviceRevoked: boolean; profileReset: boolean }> {
    if (this.signoutTask) return this.signoutTask;
    const p = this.session;
    this.signingOut = true;
    this.cancelSignIn();
    const task = (async () => {
      await this.localSignOut();
      let serviceRevoked = false;
      if (p) {
        try {
          if (p.deviceId) await this.service.revokeDevice(p.sessionToken, p.deviceId);
          await this.service.signOut(p.sessionToken).catch((e) => {
            if (!p.deviceId) throw e; // revoking the device already ended its session
          });
          serviceRevoked = true;
        } catch {
          serviceRevoked = false;
        }
      }
      let profileReset = false;
      if (mode === 'remove') profileReset = (await this.restore.removeLocal()).profileReset;
      if (mode === 'remove') this.set({ restartRequired: profileReset || this.s.restartRequired });
      return { ok: true as const, serviceRevoked, profileReset };
    })();
    this.signoutTask = task;
    try {
      return await task;
    } finally {
      this.signingOut = false;
      this.signoutTask = null;
    }
  }

  // ------------------------------------------------------------------ restore

  private requireSession(): SessionPayload | { error: string } {
    if (!this.session || !this.session.deviceId || this.signingOut || this.sessionReset) return { error: 'not-signed-in' };
    return this.session;
  }


  async refreshPending(): Promise<void> {
    const p = this.session;
    if (!p) return;
    const epoch = this.sessionEpoch;
    try {
      const head = await this.service.head(p.sessionToken);
      if (this.isCurrentSession(p, epoch)) this.set({ pendingRestore: head !== null && head !== p.lastSnapshotApplied });
    } catch (e) {
      if (this.isCurrentSession(p, epoch)) await this.onServiceError(e);
    }
  }

  async restoreCheck(snapshotId?: string) {
    const p = this.requireSession();
    if ('error' in p) return { ok: false as const, error: p.error };
    const epoch = this.sessionEpoch;
    let id = snapshotId ?? null;
    let snapshot;
    try {
      if (!id) id = await this.service.head(p.sessionToken);
      if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
      if (!id) return { ok: false as const, error: 'no-snapshot' };
      snapshot = await this.service.snapshot(p.sessionToken, id);
    } catch (e) {
      if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
      await this.onServiceError(e);
      return { ok: false as const, error: e instanceof ServiceError ? e.code : 'service-error' };
    }
    if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
    const r = await this.restore.check(snapshot, p.accountId);
    if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
    if (!r.ok) return { ok: false as const, error: 'refused', rule: r.rule, ...(r.path ? { path: r.path } : {}) };
    this.set({ pendingRestore: true });
    return { ok: true as const, snapshotId: r.staged.snapshotId, generationId: r.staged.generationId, diff: r.staged.diff };
  }

  async restoreApply(opts: { snapshotId?: string; injectFailure?: string } = {}) {
    const p = this.requireSession();
    if ('error' in p) return { ok: false as const, error: p.error };
    const epoch = this.sessionEpoch;
    if (opts.injectFailure !== undefined && !this.opts.config.allowTestHooks) return { ok: false as const, error: 'test-hooks-disabled' };
    if (!this.restore.staged || (opts.snapshotId && this.restore.staged.snapshotId !== opts.snapshotId)) {
      const c = await this.restoreCheck(opts.snapshotId);
      if (!c.ok) return c;
    }
    if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
    const r = await this.restore.apply({ expectedAccountId: p.accountId, injectFailure: opts.injectFailure as InjectionPoint | undefined });
    if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
    if (!r.ok) return { ok: false as const, error: 'apply-failed', rule: r.rule, rolledBack: r.rolledBack };
    if (!await this.recordApplied(r.snapshotId, p, epoch)) return { ok: false as const, error: 'session-changed' };
    this.set({ restartRequired: true, pendingRestore: false });
    return { ok: true as const, generationId: r.generationId, previousGenerationId: r.previousGenerationId, snapshotId: r.snapshotId, restartRequired: true };
  }

  async restoreRollback() {
    const p = this.requireSession();
    if ('error' in p) return { ok: false as const, error: p.error };
    const epoch = this.sessionEpoch;
    const r = await this.restore.rollback(p.accountId);
    if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
    if (!r.ok) return { ok: false as const, error: 'rollback-failed', rule: r.rule };
    if (!await this.recordApplied(r.snapshotId, p, epoch)) return { ok: false as const, error: 'session-changed' };
    this.set({ restartRequired: true });
    return { ok: true as const, generationId: r.generationId, snapshotId: r.snapshotId, restartRequired: true };
  }

  private async recordApplied(snapshotId: string, p: SessionPayload, epoch: number): Promise<boolean> {
    if (!this.isCurrentSession(p, epoch)) return false;
    const next = { ...p, lastSnapshotApplied: snapshotId };
    this.credentialWrite = this.opts.credentials.modifyRecord(CREDENTIAL_KEY, async () => this.isCurrentSession(p, epoch) ? { kind: 'grant', payload: next } : undefined);
    await this.credentialWrite;
    if (!this.isCurrentSession(p, epoch)) return false;
    this.session = next;
    this.set({ lastSnapshotApplied: snapshotId });
    await this.beat();
    return this.isCurrentSession(p, epoch);
  }

  // ------------------------------------------------------------------ capture

  /** Where `profiles/<p>` really lives: the agency home, or the adopted generation's tree once a restore was applied (there `profiles/<p>` is a symlink, which a capture would skip). */
  private async captureTree(): Promise<string> {
    return (await this.restore.isAdopted()) ? path.join(this.restore.paths.genHome, 'active', 'tree') : path.resolve(this.opts.agencyHome);
  }

  /**
   * Save the profile's four following files as the account's newest snapshot (the donor's runner step 9: `createSnapshot`,
   * then PUT with `If-Match: "<head>"`). Does not record `lastSnapshotApplied`: a capture applies nothing. A profile with a
   * plugin installed from a folder (`link:`, `file:`) is refused locally by the check `createSnapshot` runs, as the donor refuses it.
   */
  async captureProfile() {
    const p = this.requireSession();
    if ('error' in p) return { ok: false as const, error: p.error };
    const epoch = this.sessionEpoch;
    let head: string | null;
    try {
      head = await this.service.head(p.sessionToken);
    } catch (e) {
      if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
      await this.onServiceError(e);
      return { ok: false as const, error: e instanceof ServiceError ? e.code : 'service-error' };
    }
    if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
    const made = await createSnapshot(await this.captureTree(), {
      accountId: p.accountId,
      createdByDeviceId: p.deviceId!,
      parentId: head,
      dsh: { commit: DSH_PIN, version: this.opts.hostVersion },
      profiles: [this.opts.profile],
      now: this.opts.now,
    });
    if (!made.ok) return { ok: false as const, error: 'refused', rule: made.issues[0]?.rule ?? 'capture.failed', ...(made.issues[0]?.path ? { path: made.issues[0].path } : {}) };
    if (!made.tree.files.has(`profiles/${this.opts.profile}/package.json`)) return { ok: false as const, error: 'refused', rule: 'capture.profile-missing' };
    try {
      const saved = await this.service.putSnapshot(p.sessionToken, made.upload, head);
      if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
      return { ok: true as const, snapshotId: saved.id, parentId: head, files: [...made.tree.files.keys()].sort() };
    } catch (e) {
      if (!this.isCurrentSession(p, epoch)) return { ok: false as const, error: 'session-changed' };
      if (e instanceof ServiceError && e.status === 412) return { ok: false as const, error: 'stale-head' };
      await this.onServiceError(e);
      return { ok: false as const, error: e instanceof ServiceError ? e.code : 'service-error' };
    }
  }

  private isCurrentSession(p: SessionPayload, epoch: number): boolean {
    return !this.disposed && !this.signingOut && !this.sessionReset && this.sessionEpoch === epoch && this.session?.sessionToken === p.sessionToken;
  }
}

class FlowEnd extends Error {
  readonly reason: 'denied' | 'code-expired';
  constructor(reason: 'denied' | 'code-expired') {
    super(reason);
    this.reason = reason;
  }
}

function absolute(u: string, base: string): string {
  try {
    const url = new URL(u, base + '/');
    return /^https?:$/.test(url.protocol) ? url.toString() : base;
  } catch {
    return base;
  }
}

function safePlatform(): Platform {
  try {
    return toPlatform(process.platform);
  } catch {
    return 'linux';
  }
}

