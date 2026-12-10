// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/service-client.ts.
// Changed: the import of `@cordis-accounts/contracts` points at the contracts file beside this one; `head` and `snapshot` (the profile snapshots) left out, and the heartbeat sends no `lastSnapshotApplied`; `deviceCode` also sends the host name of this machine (`hostname`, from the `hostname` option), which the service shows on its approval page; added `getPlugins` and `putPlugins`, the plugin list of the account: `GET /v1/plugins` and `PUT /v1/plugins` with `If-Match: "<revision>"`, where a 412 answers the current list (`stale`), a 422 names the entry the service refused and why (`refused`), and a 413 names the limit the list went over (`too-large`), after the If-Match the donor's `PUT /v1/profile/snapshots` takes (packages/host-plugin/scripts/service-fixture.ts `publishSnapshot`, 93-96); the rest is as written. `me` also reads the linked sign-ins (`links`, loose) and answers `identity` (`<login>@github`, state.ts `identityOf`). `ServiceError` gains `signedOut` (a 401 with one of the service's own codes for a credential it no longer takes: `device_revoked`, `session_revoked`, `unauthorized`) and `foreign` (an answer whose body carries no code: not the service's), and the code of such an answer is the constant `NO_CODE`, the donor's `'error'`. Added `account`, the one request of the account seam (account-service.ts) to `/v1/agencies*` and `/v1/keys*`, with `If-Match` and `If-None-Match` as the caller gives them: it answers the status, the body and the `ETag` whatever the status, and throws only when no answer came; any other path is refused before a request. `call` also answers the response's `ETag`, and `code` (the service's error code of an answer) is no longer private, for the seam.
// The host's only outbound path: calls to the account service (PLAN §3 HTTP table). Every call
// goes through the injected `fetch`, so the unsigned no-network guarantee is testable with a spy.
import { Device, type DeviceCapabilityReport } from './contracts-device.ts';
import { PluginList } from './contracts-plugins.ts';
import { identityOf } from './state.ts';
import { z } from 'zod';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class ServiceError extends Error {
  readonly kind: 'unreachable' | 'http' | 'invalid';
  readonly status: number;
  readonly code: string;
  constructor(kind: 'unreachable' | 'http' | 'invalid', status: number, code: string) {
    super(`service ${kind}: ${status} ${code}`);
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
  get revoked(): boolean {
    return this.status === 401 && this.code === 'device_revoked';
  }
  /** The service itself says this server's credential is no longer good: removed, ended, lapsed, or its account gone. */
  get signedOut(): boolean {
    return this.status === 401 && SIGNED_OUT.has(this.code);
  }
  /** An answer that does not carry the service's own error code: something in between answered, not the service. */
  get foreign(): boolean {
    return this.kind === 'http' && this.code === NO_CODE;
  }
}

/** The codes of the service's 401: the server was removed (`device_revoked`), a session was ended (`session_revoked`), or no credential it accepts was presented: lapsed, or its account deleted (`unauthorized`). */
const SIGNED_OUT = new Set(['device_revoked', 'session_revoked', 'unauthorized']);

/** The code of an answer whose body names none. */
export const NO_CODE = 'error';

/** The paths the account seam reaches: `/v1/agencies` and `/v1/keys`, and what is under them; no `.` or `..` segment. */
const ACCOUNT_PATH = /^\/v1\/(?:agencies|keys)(?:\/(?!\.{1,2}(?:[/?]|$))[A-Za-z0-9_.-]+)*(?:\?[a-z0-9=&]*)?$/;

export const DeviceCodeResponse = z
  .object({
    device_code: z.string().min(1),
    user_code: z.string().min(1),
    verification_uri: z.string().min(1),
    verification_uri_complete: z.string().min(1).optional(),
    expires_in: z.number().positive(),
    interval: z.number().nonnegative().optional(),
  })
  .loose();
export type DeviceCodeResponse = z.infer<typeof DeviceCodeResponse>;

export type TokenPoll =
  | { status: 'token'; sessionToken: string }
  | { status: 'authorization_pending' | 'slow_down' | 'access_denied' | 'expired_token' };

const MeResponse = z.object({
  id: z.string(),
  displayName: z.string(),
  links: z.array(z.object({ provider: z.string(), providerLogin: z.string().optional() }).loose()).optional(),
}).loose();

/** What `PUT /v1/plugins` answered: the list saved at the next revision, the current list when the revision was stale (412), the entry the service refused and the check it failed (422), or the limit the list went over (413: `entries` or `bytes`, and the most it may hold). */
export type PluginsPut =
  | { status: 'saved'; list: PluginList }
  | { status: 'stale'; list: PluginList | null }
  | { status: 'refused'; entry: string | number | null; check: string | null }
  | { status: 'too-large'; limit: 'entries' | 'bytes'; max: number | null };

export interface ServiceClientOptions {
  baseUrl: string;
  fetch: FetchLike;
  timeoutMs: number;
  clientId: string;
  /** The host name of this machine, sent with the device-code request so the approval page can name it. */
  hostname?: string;
}

export class ServiceClient {
  readonly opts: ServiceClientOptions;
  constructor(opts: ServiceClientOptions) {
    this.opts = opts;
  }

  private async call(method: string, path: string, opts: { token?: string; body?: unknown; signal?: AbortSignal; form?: boolean; headers?: Record<string, string> } = {}): Promise<{ status: number; json: unknown; etag: string | null }> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    Object.assign(headers, opts.headers);
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const timeout = AbortSignal.timeout(this.opts.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.opts.fetch(this.opts.baseUrl + path, { method, headers, body, signal, redirect: 'error' });
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      throw new ServiceError('unreachable', 0, 'unreachable');
    }
    const text = await res.text().catch(() => '');
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, etag: res.headers.get('etag') };
  }

  /** The service's error code in an answer's body (`error`, else `code`), lowercased; `NO_CODE` when it names none. */
  static code(json: unknown): string {
    if (json && typeof json === 'object') {
      const j = json as Record<string, unknown>;
      for (const k of ['error', 'code']) if (typeof j[k] === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(j[k] as string)) return (j[k] as string).toLowerCase();
    }
    return NO_CODE;
  }

  private ok(r: { status: number; json: unknown }): unknown {
    if (r.status >= 200 && r.status < 300) return r.json;
    throw new ServiceError('http', r.status, ServiceClient.code(r.json));
  }

  async deviceCode(signal?: AbortSignal): Promise<DeviceCodeResponse> {
    const body = { client_id: this.opts.clientId, scope: 'device', ...(this.opts.hostname ? { hostname: this.opts.hostname } : {}) };
    const r = this.ok(await this.call('POST', '/api/auth/device/code', { body, signal }));
    const p = DeviceCodeResponse.safeParse(r);
    if (!p.success) throw new ServiceError('invalid', 200, 'device_code.invalid');
    return p.data;
  }

  async deviceToken(deviceCode: string, signal?: AbortSignal): Promise<TokenPoll> {
    const r = await this.call('POST', '/api/auth/device/token', {
      body: { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode, client_id: this.opts.clientId },
      signal,
    });
    if (r.status >= 200 && r.status < 300) {
      const j = r.json as Record<string, unknown> | null;
      const token = j && (typeof j.access_token === 'string' ? j.access_token : typeof j.token === 'string' ? j.token : null);
      if (!token) throw new ServiceError('invalid', r.status, 'device_token.invalid');
      return { status: 'token', sessionToken: token };
    }
    const code = ServiceClient.code(r.json);
    if (code === 'authorization_pending' || code === 'slow_down' || code === 'access_denied' || code === 'expired_token') return { status: code };
    throw new ServiceError('http', r.status, code);
  }

  async me(token: string, signal?: AbortSignal): Promise<{ id: string; displayName: string; identity?: string }> {
    const p = MeResponse.safeParse(this.ok(await this.call('GET', '/v1/me', { token, signal })));
    if (!p.success) throw new ServiceError('invalid', 200, 'me.invalid');
    const identity = identityOf(p.data);
    return { id: p.data.id, displayName: p.data.displayName, ...(identity ? { identity } : {}) };
  }

  async registerDevice(token: string, report: DeviceCapabilityReport, signal?: AbortSignal): Promise<Device> {
    const p = Device.safeParse(this.ok(await this.call('POST', '/v1/devices/register', { token, body: report, signal })));
    if (!p.success) throw new ServiceError('invalid', 200, 'device.invalid');
    return p.data;
  }

  async heartbeat(token: string, deviceId: string): Promise<void> {
    this.ok(await this.call('POST', `/v1/devices/${encodeURIComponent(deviceId)}/heartbeat`, { token, body: {} }));
  }

  /** `GET /v1/plugins`: the account's plugin list and its revision (0 before the account has one). */
  async getPlugins(token: string, signal?: AbortSignal): Promise<PluginList> {
    const p = PluginList.safeParse(this.ok(await this.call('GET', '/v1/plugins', { token, signal })));
    if (!p.success) throw new ServiceError('invalid', 200, 'plugins.invalid');
    return p.data;
  }

  /** `PUT /v1/plugins` with `If-Match: "<revision>"`: the whole list, saved only if the account is still at that revision. */
  async putPlugins(token: string, revision: number, plugins: PluginList['plugins'], signal?: AbortSignal): Promise<PluginsPut> {
    const r = await this.call('PUT', '/v1/plugins', { token, body: { plugins }, headers: { 'if-match': `"${revision}"` }, signal });
    if (r.status === 412) {
      const current = PluginList.safeParse(r.json);
      return { status: 'stale', list: current.success ? current.data : null };
    }
    if (r.status === 413 && ServiceClient.code(r.json) === 'payload_too_large') {
      const j = r.json as Record<string, unknown>;
      return { status: 'too-large', limit: j.limit === 'bytes' ? 'bytes' : 'entries', max: typeof j.max === 'number' && Number.isSafeInteger(j.max) ? j.max : null };
    }
    if (r.status === 422) {
      const j = (r.json && typeof r.json === 'object' ? r.json : {}) as Record<string, unknown>;
      const entry = typeof j.entry === 'string' || typeof j.entry === 'number' ? j.entry : typeof j.name === 'string' ? j.name : typeof j.index === 'number' ? j.index : null;
      const check = typeof j.check === 'string' ? j.check : typeof j.reason === 'string' ? j.reason : null;
      return { status: 'refused', entry, check };
    }
    const p = PluginList.safeParse(this.ok(r));
    if (!p.success) throw new ServiceError('invalid', 200, 'plugins.invalid');
    return { status: 'saved', list: p.data };
  }

  /**
   * One request of the account seam (account-service.ts): the agencies and their skills, and the keys, of the account. Answers
   * the status, the body and the `ETag` whatever the status; throws `unreachable` only when no answer came. A path outside
   * `/v1/agencies` and `/v1/keys` is refused before any request, so the seam reaches nothing else with this server's credential.
   */
  async account(token: string, method: 'GET' | 'PUT' | 'DELETE', path: string, opts: { body?: unknown; ifMatch?: string; ifNoneMatch?: string } = {}): Promise<{ status: number; json: unknown; etag: string | null }> {
    if (!ACCOUNT_PATH.test(path)) throw new Error(`not a path of the account seam: ${path}`);
    const headers: Record<string, string> = {};
    if (opts.ifMatch !== undefined) headers['if-match'] = opts.ifMatch;
    if (opts.ifNoneMatch !== undefined) headers['if-none-match'] = opts.ifNoneMatch;
    return this.call(method, path, { token, body: opts.body, headers });
  }

  async revokeDevice(token: string, deviceId: string): Promise<void> {
    this.ok(await this.call('POST', `/v1/devices/${encodeURIComponent(deviceId)}/revoke`, { token, body: {} }));
  }

  async signOut(token: string): Promise<void> {
    this.ok(await this.call('POST', '/api/auth/sign-out', { token, body: {} }));
  }
}
