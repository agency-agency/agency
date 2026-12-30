// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/host.ts.
// Changed: `accountState`, `accountStateOrNull`, `explain` and the account-state/v1 imports left out (browser-extension seam); `HostEvent` is the donor's `state` kind only (its `restore` kind went with the restore), and `broadcast` sends the host state, not the account-state projection; the restore engine and everything only it used left out (`restoreEvents`, the start reconcile of the restored snapshot, `discardStaged` and `removeLocal` at sign-out, the `mode` of `signOut`, `refreshPending`, `restoreCheck`, `restoreApply`, `restoreRollback`, `recordApplied`, `requireSession`, the snapshot the heartbeat reports, and the restore state), with the capture the earlier agency file added (`captureTree`, `captureProfile`, `DSH_PIN`); `dshHome` is `agencyHome`. New: `sync`, the plugin list of the account (sync.ts), begun once a sign-in has registered this server and at a start that finds a record, tried again after each heartbeat the service answers, and ended at sign-out; `signOut` tells the service first (the device revoke and the sign-out, as written) and forgets the record after, whether or not the service answered, where the donor forgot it first; a 401 that is the service's own word but not `device_revoked` (`unauthorized` or `session_revoked`: a sign-in that lapsed or ended, or an account that is gone) signs out with the `revoked` code and its own message (`lapsedMessage`), where the donor signed out at `device_revoked` alone; any other 401 (a page from something in between, a code the service does not send) keeps the credential and is `service-unreachable`, as a 5xx, an answer carrying no code of the service's, and a service that does not answer are; the device-code request carries this machine's host name (`hostname`, default `os.hostname()`). `isCurrentSession` and the helpers after the class (`FlowEnd`, `absolute`, `safePlatform`) are as written. The session record and the state account carry `identity` (`<login>@github`, read at sign-in), which `status` and `login` print. `missingKeys` (keys.ts) names the keys the account's plugins expect. The session record also keeps `synced` (`saveSynced`), the names the plugin list held when it last matched the account's, and the device registration writes the record from the session as it stands. A heartbeat of a server whose registration got no answer registers it, where the donor's heartbeat waited for a device. The start reads the record with `readSession` (state.ts), where the donor parsed it whole: a field this build cannot read takes its default instead of signing the server out. The plugin list sync waits until this server has registered (the service refuses the list to a server that has not, `device_not_registered`): a start whose record has no device registers before it begins the sync. A device-code request the service's rate limit refuses (429) ends the sign-in with `too-many-requests` (`limited`). `opts.repo` is what the plugin list sync reads of a repository and of agency's index. A sign-out the service decides (revoked or lapsed) carries its reason in the same state change as the sign-out, where the donor set it after the credential record was deleted, so a status read in between said `Logged out.` without it. A refusal of the service other than the rate limit is told by its status and code (`requestError`), not as an unexpected problem; a 5xx, a 401 that is not the service's own word and an answer that is not the service's read as the service not answering, for the sign-in as for the heartbeat; the failure of `startSignIn` carries that sentence. The account seam (account-service.ts): `seamState` says whether this server is signed in, to which account (its id), as whom and as which device, never the token, and `seamRequest` makes one request of the seam with the session's token, which never leaves this class and the service client; a 401 that is the service's own word signs this server out there as at the heartbeat. `opts.check` (the plugin's `account/check` event) is called once the start has restored a registered session (its own heartbeat does not call it a second time), once a sign-in has registered this server, and after each heartbeat the service answers, a heartbeat that registers this server included; `beat` is `heartbeat` plus that call.
// AccountHost: the plugin's state machine. Owns the credential record, the device-code flow,
// the heartbeat and the state fan-out. The verbs call into it; it never reads
// HOME, and it makes no outbound request unless a credential record exists or a person starts
// "Sign in on this device".
import type { DeviceCapabilityReport } from './contracts-device.ts';
import type { Platform } from './contracts-capabilities.ts';
import type { HostPluginConfig } from './config.ts';
import os from 'node:os';
import { declareCapabilities, toPlatform } from './platform-capabilities.ts';
import { measureCapabilitiesFromProcess } from './platform-process.ts';
import type { AuthorizationSeam, AuthorizationSession, CredentialsSeam } from './seams.ts';
import { type FetchLike, ServiceClient, ServiceError } from './service-client.ts';
import {
  CREDENTIAL_KEY,
  type HostState,
  type HostStateError,
  SessionPayload,
  initialState,
  isoSeconds,
  lapsedMessage,
  readSession,
  safeDisplayName,
  stateError,
} from './state.ts';
import type { RepoReader } from './repository.ts';
import { PluginSync } from './sync.ts';
import { type MissingKey, type SettingsSeam, missingKeys } from './keys.ts';

export interface AccountHostOptions {
  config: HostPluginConfig;
  credentials: CredentialsSeam;
  authorization: AuthorizationSeam;
  agencyHome: string;
  hostVersion: string;
  /** Set when the plugin cannot run (bad settings, unsupported platform): every state answer is 503. */
  misconfigured?: string | null;
  fetch?: FetchLike;
  now?: () => Date;
  /** This machine's host name, sent with the device-code request; default `os.hostname()`. */
  hostname?: string;
  /** The settings service, read at each `status` (it comes and goes with the core); undefined while there is none. */
  settings?: () => SettingsSeam | undefined;
  /** What the plugin list sync reads of a repository and of agency's index; default: the reader of repo-facts (a test passes a stand-in). */
  repo?: RepoReader;
  /** The profile's folder, whose pnpm-lock.yaml records the integrity of each registry copy; undefined when the core gives none. */
  profileDir?: string;
  /** One line for the core's log (the plugin list sync's failures). */
  log?: (message: string) => void;
  /** Called when the account may have changed: a start that restored a registered session, a sign-in that registered, a heartbeat the service answered. */
  check?: () => void;
  /** Capability report source (tests inject; default measures this process or declares `config.declarePlatform`). */
  capabilityReport?: () => DeviceCapabilityReport;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export type HostEvent = { kind: 'state'; state: HostState };
type SigninStartResult = { ok: true; userCode: string; verificationUri: string; verificationUriComplete: string; expiresIn: number } | { ok: false; error: string; message?: string };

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
  /** The plugin list of the account, kept in step with this server's plugin manager while signed in. */
  readonly sync: PluginSync;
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
  private signoutTask: Promise<{ ok: true; serviceRevoked: boolean }> | null = null;
  private credentialWrite: Promise<unknown> = Promise.resolve();
  private startingSignIn: Promise<SigninStartResult> | null = null;

  constructor(opts: AccountHostOptions) {
    this.opts = opts;
    const now = opts.now ?? (() => new Date());
    this.s = initialState(now());
    this.platform = opts.config.declarePlatform ?? safePlatform();
    this.service = new ServiceClient({
      baseUrl: opts.config.serviceUrl,
      // Resolved per call so a spy installed on globalThis.fetch sees every request.
      fetch: opts.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      timeoutMs: opts.config.requestTimeoutMs,
      clientId: opts.config.clientId,
      hostname: opts.hostname ?? safeHostname(),
    });
    this.sync = new PluginSync(
      {
        // The service lets a server that has not registered only read whose account it is and register
        // (403 device_not_registered): the list waits for the registration, which the heartbeat retries.
        session: () => (this.session?.deviceId && this.syncable() ? { token: this.session.sessionToken, epoch: this.sessionEpoch } : null),
        current: (epoch) => this.session !== null && this.syncable() && this.sessionEpoch === epoch,
        synced: () => this.session?.synced ?? [],
        saveSynced: (names, epoch) => this.saveSynced(names, epoch),
        serviceError: (e) => this.onServiceError(e),
        publish: (plugins) => {
          if (this.session) this.set({ plugins });
        },
        log: (message) => this.opts.log?.(message),
        profileDir: () => this.opts.profileDir,
      },
      this.service,
      opts.repo,
    );
  }

  /**
   * The keys the account's plugins expect that this machine does not have (keys.ts). Empty while signed out, before the
   * list has been read, or without a plugin manager or settings service; never throws.
   */
  async missingKeys(): Promise<MissingKey[]> {
    const manager = this.sync.manager();
    const settings = this.opts.settings?.();
    if (!this.session || !manager || !settings) return [];
    try {
      return await missingKeys(manager, settings, this.sync.listedNames());
    } catch (e) {
      this.opts.log?.(`could not read which keys the plugins expect: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  }

  /** Not signing out, not disposed: the plugin list may be read and written. */
  private syncable(): boolean {
    return !this.disposed && !this.signingOut && !this.sessionReset;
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

  /** Activation: read the record (no network if absent); signed in, merge the account's plugin list. */
  async start(): Promise<void> {
    if (this.opts.misconfigured) return;
    const epoch = this.sessionEpoch;
    const current = () => !this.disposed && !this.signingOut && !this.sessionReset && this.sessionEpoch === epoch;
    const rec = await this.opts.credentials.readRecord(CREDENTIAL_KEY).catch(() => undefined);
    if (!current()) return;
    const payload = rec && rec.kind === 'grant' ? readSession(rec.payload, this.platform, this.now()) : null;
    if (!payload) return; // unsigned: nothing else happens, nothing goes out
    this.adopt(payload);
    const adopted = this.sessionEpoch;
    // Registered first, as at sign-in: before it registers, the service does not let this server read the list.
    if (!payload.deviceId) await this.registerDevice().catch(() => undefined);
    if (!this.session || !this.isCurrentSession(this.session, adopted)) return;
    this.sync.begin('start');
    if (payload.deviceId) await this.heartbeat();
    this.startHeartbeat();
    // One check for the restored session, the start's own heartbeat included.
    if (this.session?.deviceId && this.isCurrentSession(this.session, adopted)) this.check();
  }

  dispose(): void {
    this.disposed = true;
    this.stopHeartbeat();
    this.sync.end();
    this.signinAbort?.abort(new Error('disposed'));
    this.listeners.clear();
  }

  private adopt(p: SessionPayload): void {
    if (this.session?.sessionToken !== p.sessionToken) this.sessionEpoch++;
    this.session = p;
    this.set({
      state: p.deviceId ? 'device-registered' : 'signed-in',
      account: { id: p.accountId, displayName: p.displayName, ...(p.identity ? { identity: p.identity } : {}) },
      device: p.deviceId && p.alias ? { id: p.deviceId, label: p.alias, platform: p.platform } : null,
      lastError: null,
      signin: null,
      plugins: this.sync.view(),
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

  /** One heartbeat, then the account check when the service answered it. */
  async beat(): Promise<void> {
    if (await this.heartbeat()) this.check();
  }

  /**
   * One heartbeat. 401 device_revoked signs this host out with lastError revoked; once the service answers, the plugin list sends what waits.
   * @returns whether the service answered and this server is registered in the session it was made for.
   */
  private async heartbeat(): Promise<boolean> {
    const p = this.session;
    if (!p) return false;
    const epoch = this.sessionEpoch;
    // A sign-in whose registration got no answer registers now, in the heartbeat's place.
    if (!p.deviceId) {
      await this.registerDevice();
      if (!this.session?.deviceId || !this.isCurrentSession(this.session, epoch)) return false;
      this.sync.retry();
      return true;
    }
    try {
      await this.service.heartbeat(p.sessionToken, p.deviceId);
      if (!this.isCurrentSession(p, epoch)) return false;
      if (this.s.state === 'error') this.adopt(p);
      this.sync.retry();
      return true;
    } catch (e) {
      if (this.isCurrentSession(p, epoch)) await this.onServiceError(e);
      return false;
    }
  }

  /** Whether the session, as it stands now, has registered this server. */
  private registered(): boolean {
    return Boolean(this.session?.deviceId);
  }

  /** Tell the sibling plugins the account may have changed (`account/check`); a listener that throws never breaks the host. */
  private check(): void {
    try {
      this.opts.check?.();
    } catch (e) {
      this.opts.log?.(`a listener of account/check failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ------------------------------------------------------------------ the account seam (account-service.ts)

  /** Whether this server is signed in, to which account, as whom and as which device: never the token. */
  seamState(): { signedIn: boolean; accountId?: string; identity?: string; deviceId?: string } {
    const p = this.syncable() ? this.session : null;
    if (!p) return { signedIn: false };
    return { signedIn: true, accountId: p.accountId, ...(p.identity ? { identity: p.identity } : {}), ...(p.deviceId ? { deviceId: p.deviceId } : {}) };
  }

  /**
   * One request of the account seam with this server's credential, which goes to the service client and nowhere else.
   * @returns the answer whatever its status; `signed-out` with no session, and when the service's own 401 ends it (this server
   *   is signed out then, as at the heartbeat); `unregistered` before this server has registered (the service lets it read nothing
   *   until then); `unreachable` when no answer came, or a 401 came that is not the service's own word.
   */
  async seamRequest(method: 'GET' | 'PUT' | 'DELETE', path: string, opts: { body?: unknown; ifMatch?: string; ifNoneMatch?: string } = {}): Promise<{ status: number; json: unknown; etag: string | null } | 'signed-out' | 'unregistered' | 'unreachable'> {
    const p = this.session;
    if (!p || !this.syncable()) return 'signed-out';
    if (!p.deviceId) return 'unregistered';
    const epoch = this.sessionEpoch;
    let answer: { status: number; json: unknown; etag: string | null };
    try {
      answer = await this.service.account(p.sessionToken, method, path, opts);
    } catch (e) {
      if (e instanceof ServiceError) return 'unreachable';
      throw e;
    }
    if (answer.status !== 401) return answer;
    const refused = new ServiceError('http', 401, ServiceClient.code(answer.json));
    if (!refused.signedOut) return 'unreachable';
    if (this.isCurrentSession(p, epoch)) await this.onServiceError(refused);
    return 'signed-out';
  }

  private async onServiceError(e: unknown): Promise<void> {
    // Only the service's own word signs this server out; a 401 from anything else (a proxy's page) is a passing failure.
    if (e instanceof ServiceError && e.signedOut) {
      // The reason is part of the same change as the sign-out, so a status read while the record is deleted already says why.
      const lastError = e.revoked ? stateError('revoked') : stateError('revoked', lapsedMessage);
      await this.localSignOut(lastError);
      this.set({ lastError });
      return;
    }
    if (this.session) this.set({ state: 'error', lastError: requestError(e, false) });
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
        ...(me.identity ? { identity: me.identity } : {}),
        deviceId: null,
        alias: null,
        platform: this.platform,
        since: isoSeconds(this.now()),
      });
      // The flow commits through ctx.credentials before resolving (NOT_COMMITTED otherwise).
      this.credentialWrite = this.opts.credentials.modifyRecord(CREDENTIAL_KEY, async () => !all.aborted && this.sessionEpoch === epoch ? { kind: 'grant', payload } : undefined);
      await this.credentialWrite;
      all.throwIfAborted();
      if (this.sessionEpoch !== epoch) throw new Error('session changed during sign-in');
      this.adopt(payload);
      const signedIn = this.sessionEpoch;
      await this.registerDevice();
      this.startHeartbeat();
      if (this.isCurrentSession(payload, signedIn)) {
        this.sync.begin('signin');
        // Registered: the sibling plugins may read the account now. A registration that got no answer is checked by the heartbeat that registers.
        if (this.registered()) this.check();
      }
    } catch (e) {
      this.signinReady?.reject(e);
      if (!this.session) {
        if (e instanceof FlowEnd && e.reason === 'denied') this.set({ state: 'signed-out', signin: null, lastError: stateError('denied') });
        else if (e instanceof FlowEnd) this.set({ state: 'error', signin: null, lastError: stateError('code-expired') });
        else if (all.aborted) this.set({ state: 'signed-out', signin: null, lastError: null });
        else this.set({ state: 'error', signin: null, lastError: requestError(e, true) });
      }
      throw e;
    } finally {
      this.signinAbort = null;
      this.signinReady = null;
    }
  }

  /** Keep the names the plugin list holds in the session record, for the next start. */
  private async saveSynced(names: string[], epoch: number): Promise<void> {
    const p = this.session;
    if (!p || !this.isCurrentSession(p, epoch)) return;
    const written = this.credentialWrite.catch(() => undefined).then(() =>
      this.opts.credentials.modifyRecord(CREDENTIAL_KEY, async () => {
        if (!this.isCurrentSession(p, epoch)) return undefined;
        this.session = { ...this.session!, synced: names };
        return { kind: 'grant', payload: this.session };
      }),
    );
    this.credentialWrite = written;
    await written;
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
      // Made from the session as it stands when the record is written: the plugin list may have kept names since.
      let next: SessionPayload | undefined;
      this.credentialWrite = this.opts.credentials.modifyRecord(CREDENTIAL_KEY, async () => {
        if (!this.isCurrentSession(p, epoch)) return undefined;
        next = { ...this.session!, deviceId: device.id, alias: device.alias };
        return { kind: 'grant', payload: next };
      });
      await this.credentialWrite;
      if (!this.isCurrentSession(p, epoch) || next === undefined) return;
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
      const failed = requestError(e, true);
      return { ok: false, error: failed.code === 'unknown' ? 'signin-failed' : failed.code, message: failed.message };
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

  private localSignOut(lastError: HostState['lastError'] = null): Promise<void> {
    if (this.sessionReset) return this.sessionReset;
    this.stopHeartbeat();
    this.sessionEpoch++;
    this.session = null;
    this.sync.end();
    this.set({ state: 'signed-out', account: null, device: null, lastError, signin: null, plugins: null });
    // Reset does not finish while a credential write from the old sign-in can still complete. The plugins stay installed.
    const reset = (async () => {
      await this.credentialWrite.catch(() => undefined);
      await this.opts.credentials.deleteRecord(CREDENTIAL_KEY);
    })();
    this.sessionReset = reset;
    void reset.finally(() => { if (this.sessionReset === reset) this.sessionReset = null; }).catch(() => undefined);
    return reset;
  }

  /**
   * Tell the service to remove this server (the device revoke, which ends its session, then the sign-out), then delete the
   * record. The plugins stay installed. Upstream "nothing revokes", so the service call is ours; a service failure never
   * blocks the local sign-out.
   */
  async signOut(): Promise<{ ok: true; serviceRevoked: boolean }> {
    if (this.signoutTask) return this.signoutTask;
    const p = this.session;
    this.signingOut = true;
    this.cancelSignIn();
    this.stopHeartbeat();
    this.sync.end();
    const task = (async () => {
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
      await this.localSignOut();
      return { ok: true as const, serviceRevoked };
    })();
    this.signoutTask = task;
    try {
      return await task;
    } finally {
      this.signingOut = false;
      this.signoutTask = null;
    }
  }

  private isCurrentSession(p: SessionPayload, epoch: number): boolean {
    return !this.disposed && !this.signingOut && !this.sessionReset && this.sessionEpoch === epoch && this.session?.sessionToken === p.sessionToken;
  }
}

/** The service's rate limit refused the request (429 `too_many_requests`). */
function limited(e: unknown): boolean {
  return e instanceof ServiceError && e.status === 429;
}

/**
 * What `status` says of a failed request to the service. No answer, a 5xx, a 401 that is not the service's own word and an answer
 * that is not the service's are the service not answering; the rate limit has its own sentence; any other answer is named by its
 * status and code, so the person sees what the service said and not "unexpected problem".
 * @param signin Whether the request began or finished the sign-in (the rate limit's sentence is about sign-in requests).
 */
function requestError(e: unknown, signin: boolean): HostStateError {
  if (!(e instanceof ServiceError)) return stateError('unknown');
  if (e.kind === 'unreachable' || e.status >= 500 || e.status === 401 || e.foreign) return stateError('service-unreachable');
  if (signin && limited(e)) return stateError('too-many-requests');
  if (e.kind === 'invalid') return stateError('unknown', 'The account service answered with something this version of agency does not understand.');
  return stateError('unknown', `The account service refused ${signin ? 'the sign-in' : 'a request from this server'}: it answered ${String(e.status)} (${e.code}).`);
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

function safeHostname(): string | undefined {
  try {
    return os.hostname() || undefined;
  } catch {
    return undefined;
  }
}

function safePlatform(): Platform {
  try {
    return toPlatform(process.platform);
  } catch {
    return 'linux';
  }
}

