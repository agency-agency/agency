// brave/accounts-style service features over the account domain, in our own TypeScript:
//  - per-service tokens: a short-lived ES256 JWT with aud = service name, issued to a signed-in session
//    for a registered service and verified by audience (and against the live session);
//  - per-service deletion webhooks: every registered service with a URL gets `account.deleted`, with
//    retry and backoff and a delivery log;
//  - per-service key slots: at most two per (account, service), each with a serial number that counts
//    overwrites. Reserved for end-to-end encryption; `Account.e2eKeySlot` stays null.
// Shape read from brave/accounts@c6074030 (services/jwt.go, services/webhook.go, datastore/user_keys.go);
// no code copied. Runtime-neutral: Web Crypto via jose, fetch, AbortSignal. Keys are generated at
// runtime and persisted in the private store, or explicitly supplied by a host's own secret store.
import { SignJWT, exportJWK, generateKeyPair, importJWK, jwtVerify, type CryptoKey, type JWK } from 'jose';
import type { AccountDomain, EventSink, Principal } from './domain.ts';
import { DomainError } from './errors.ts';
import { opaqueId } from './ids.ts';
import type { DomainEvent, FullStore, KeySlotRecord, SigningKeyRecord, WebhookAttempt, WebhookDeliveryRecord, WebhookDeliveryState } from './store.ts';

export const SERVICE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const KEY_NAME = /^[A-Za-z0-9._-]{1,32}$/;
/** brave/accounts `MaxUserKeysPerService`. */
export const MAX_KEY_SLOTS_PER_SERVICE = 2;
export const SERVICE_TOKEN_TYP = 'service+jwt';
const ALG = 'ES256';
const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface ServiceConfig {
  /** Audience of its tokens and key-slot namespace, e.g. `sync`. */
  name: string;
  /** Receives `account.deleted` (POST, JSON, Bearer webhook token with aud = name). http(s) only. */
  deletionWebhookUrl?: string;
}

export interface ServiceTokenKeys {
  kid: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicJwk: JWK;
}

/** Generate a fresh ES256 signing key in memory. The private key is non-extractable. */
export async function generateServiceTokenKeys(): Promise<ServiceTokenKeys> {
  const { privateKey, publicKey } = await generateKeyPair(ALG, { extractable: false });
  const kid = opaqueId('key');
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg: ALG, use: 'sig' };
  return { kid, privateKey, publicKey, publicJwk };
}

async function generateStoredSigningKey(createdAt: string): Promise<SigningKeyRecord> {
  // Extraction is needed only to write the private credential to the private database. Imported
  // runtime keys are non-extractable again. The private JWK never enters JWKS or a response.
  const { privateKey, publicKey } = await generateKeyPair(ALG, { extractable: true });
  const kid = opaqueId('key');
  return {
    kid,
    publicJwk: { ...(await exportJWK(publicKey)), kid, alg: ALG, use: 'sig' },
    privateJwk: { ...(await exportJWK(privateKey)), kid, alg: ALG, use: 'sig' },
    createdAt,
  };
}

async function importStoredSigningKey(record: SigningKeyRecord): Promise<ServiceTokenKeys> {
  return {
    kid: record.kid,
    privateKey: (await importJWK(record.privateJwk, ALG)) as CryptoKey,
    publicKey: (await importJWK(record.publicJwk, ALG)) as CryptoKey,
    publicJwk: { ...record.publicJwk },
  };
}

export interface WebhookOptions {
  /** Attempts before a delivery is marked failed. Default 5. */
  maxAttempts?: number;
  /** First retry delay; doubles per attempt. Default 30 s. */
  baseDelayMs?: number;
  /** Cap on the retry delay. Default 1 h. */
  maxDelayMs?: number;
  /** Per-request timeout. Default 10 s (brave/accounts `webhookTimeout`). */
  timeoutMs?: number;
  /** Attempt each new delivery once inside the deletion request. Default true. */
  attemptOnEnqueue?: boolean;
}

export interface ServiceFeaturesDeps {
  domain: AccountDomain;
  /** Defaults to the domain's store, which must then also implement ServiceStore. If given, it must be that same store. */
  store?: FullStore;
  services: ServiceConfig[];
  /** `iss` of every token, normally the service origin. */
  issuer: string;
  /** Override for a host-managed key. Omit to persist and rotate keys through the domain store. */
  keys?: ServiceTokenKeys;
  /** Service token lifetime. Default 300 s; at most 3600 s. */
  tokenTtlSeconds?: number;
  /** Webhook token lifetime. Default 60 s (brave/accounts `webhookTokenExpiration`). */
  webhookTokenTtlSeconds?: number;
  fetch?: typeof fetch;
  webhooks?: WebhookOptions;
  /** Attach the deletion-webhook sink to the domain. Default true. */
  attachSink?: boolean;
}

export interface IssuedServiceToken {
  token: string;
  service: string;
  expiresAt: string;
}

export interface VerifiedServiceToken {
  accountId: string;
  sessionId: string;
  service: string;
  expiresAt: string;
}

/** Key slot as returned to its owner (no accountId). */
export type KeySlot = Omit<KeySlotRecord, 'accountId'>;

export interface DeliveryRunResult {
  attempted: number;
  delivered: number;
  failed: number;
}

function invalidToken(reason: string): never {
  throw new DomainError('invalid_token', { reason });
}

export class ServiceFeatures {
  #deliveryTail: Promise<void> = Promise.resolve();
  readonly domain: AccountDomain;
  readonly store: FullStore;
  readonly issuer: string;
  readonly #services: Map<string, ServiceConfig>;
  #keys: ServiceTokenKeys;
  readonly #persistentKeys: boolean;
  #publicKeys: JWK[];
  readonly #ttl: number;
  readonly #webhookTtl: number;
  readonly #fetch: typeof fetch;
  readonly #wh: Required<WebhookOptions>;

  private constructor(deps: ServiceFeaturesDeps, keys: ServiceTokenKeys) {
    this.domain = deps.domain;
    const store = (deps.store ?? deps.domain.store) as FullStore;
    if (store !== deps.domain.store) throw new Error('ServiceFeatures must share the domain store');
    if (typeof store.putKeySlot !== 'function' || typeof store.putDelivery !== 'function') throw new Error('store does not implement ServiceStore');
    this.store = store;
    this.issuer = deps.issuer;
    this.#keys = keys;
    this.#persistentKeys = deps.keys === undefined;
    this.#publicKeys = [{ ...keys.publicJwk }];
    this.#ttl = deps.tokenTtlSeconds ?? 300;
    if (!(this.#ttl > 0 && this.#ttl <= 3600)) throw new Error('tokenTtlSeconds must be in (0, 3600]');
    this.#webhookTtl = deps.webhookTokenTtlSeconds ?? 60;
    this.#fetch = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#wh = {
      maxAttempts: deps.webhooks?.maxAttempts ?? 5,
      baseDelayMs: deps.webhooks?.baseDelayMs ?? 30_000,
      maxDelayMs: deps.webhooks?.maxDelayMs ?? 3_600_000,
      timeoutMs: deps.webhooks?.timeoutMs ?? 10_000,
      attemptOnEnqueue: deps.webhooks?.attemptOnEnqueue ?? true,
    };
    this.#services = new Map();
    for (const s of deps.services) {
      if (!SERVICE_NAME.test(s.name)) throw new Error(`invalid service name: ${s.name}`);
      if (this.#services.has(s.name)) throw new Error(`duplicate service: ${s.name}`);
      if (s.deletionWebhookUrl !== undefined) {
        const u = new URL(s.deletionWebhookUrl);
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password)
          throw new Error(`invalid deletion webhook URL for service ${s.name}`);
      }
      this.#services.set(s.name, { ...s });
    }
  }

  static async create(deps: ServiceFeaturesDeps): Promise<ServiceFeatures> {
    const store = (deps.store ?? deps.domain.store) as FullStore;
    if (store !== deps.domain.store) throw new Error('ServiceFeatures must share the domain store');
    if (typeof store.putKeySlot !== 'function' || typeof store.putDelivery !== 'function') throw new Error('store does not implement ServiceStore');
    let keys = deps.keys;
    if (!keys) {
      if (typeof store.getActiveSigningKey !== 'function' || typeof store.rotateSigningKey !== 'function') throw new Error('store does not implement SigningKeyStore');
      let active = await store.getActiveSigningKey();
      if (!active) {
        await store.rotateSigningKey(await generateStoredSigningKey(deps.domain.now().toISOString()), null);
        active = await store.getActiveSigningKey();
      }
      if (!active) throw new Error('signing key initialization failed');
      keys = await importStoredSigningKey(active);
    }
    const f = new ServiceFeatures(deps, keys);
    await f.refreshSigningKeys();
    if (deps.attachSink ?? true) deps.domain.addEventSink(f.sink);
    return f;
  }

  #now(): Date {
    return this.domain.now();
  }

  #service(name: unknown): ServiceConfig {
    const s = typeof name === 'string' ? this.#services.get(name) : undefined;
    if (!s) throw new DomainError('unknown_service');
    return s;
  }

  listServices(): Array<{ name: string; deletionWebhook: boolean }> {
    return [...this.#services.values()].map((s) => ({ name: s.name, deletionWebhook: s.deletionWebhookUrl !== undefined }));
  }

  /** Public JWKS so a service can verify tokens offline (aud = its own name). */
  jwks(): { keys: JWK[] } {
    return { keys: this.#publicKeys.map((key) => ({ ...key })) };
  }

  /** Refresh before serving JWKS so rotations by another process become visible immediately. */
  async refreshSigningKeys(): Promise<void> {
    if (!this.#persistentKeys) return;
    const records = await this.store.listSigningKeys();
    const active = await this.#activeKeys();
    const keys = new Map(records.map((key) => [key.kid, { ...key.publicJwk }]));
    keys.set(active.kid, { ...active.publicJwk });
    this.#publicKeys = [...keys.values()];
  }

  async #activeKeys(): Promise<ServiceTokenKeys> {
    if (!this.#persistentKeys) return this.#keys;
    const active = await this.store.getActiveSigningKey();
    if (!active) throw new Error('active signing key missing');
    if (active.kid !== this.#keys.kid) this.#keys = await importStoredSigningKey(active);
    return this.#keys;
  }

  /** Operator action. Old public keys stay published so tokens survive a restart and rotation. */
  async rotateSigningKeys(): Promise<{ kid: string }> {
    if (!this.#persistentKeys) throw new Error('signing keys are managed externally');
    const active = await this.store.getActiveSigningKey();
    const next = await generateStoredSigningKey(this.#now().toISOString());
    if (!(await this.store.rotateSigningKey(next, active?.kid ?? null))) throw new Error('signing key rotation conflicted; retry');
    await this.refreshSigningKeys();
    return { kid: next.kid };
  }

  // ---------------------------------------------------------------- per-service tokens

  /** Issue a short-lived token for `service` to the calling (live, unrevoked) session. */
  async issueServiceToken(p: Principal, service: unknown): Promise<IssuedServiceToken> {
    const svc = this.#service(service);
    await this.domain.observeSession(p); // refuses revoked / outdated / expired / deleted
    const iat = Math.floor(this.#now().getTime() / 1000);
    const sessionExp = Math.floor(Date.parse(p.expiresAt) / 1000);
    const exp = Math.min(iat + this.#ttl, sessionExp); // never outlives the session
    const keys = await this.#activeKeys();
    const token = await new SignJWT({ sid: p.sessionId, use: 'service' })
      .setProtectedHeader({ alg: ALG, kid: keys.kid, typ: SERVICE_TOKEN_TYP })
      .setIssuer(this.issuer)
      .setSubject(p.accountId)
      .setAudience(svc.name)
      .setIssuedAt(iat)
      .setExpirationTime(exp)
      .setJti(opaqueId('jti'))
      .sign(keys.privateKey);
    return { token, service: svc.name, expiresAt: new Date(exp * 1000).toISOString() };
  }

  async #verify(token: unknown, service: string, use: 'service' | 'webhook') {
    if (typeof token !== 'string' || token.length === 0 || token.length > 4096) invalidToken('malformed');
    try {
      const { payload } = await jwtVerify(token, async (header) => {
        if (!this.#persistentKeys) {
          if (header.kid !== this.#keys.kid) invalidToken('signature');
          return this.#keys.publicKey;
        }
        if (typeof header.kid !== 'string') invalidToken('signature');
        const record = await this.store.getSigningKey(header.kid);
        if (!record) invalidToken('signature');
        return importJWK(record.publicJwk, ALG);
      }, {
        algorithms: [ALG],
        issuer: this.issuer,
        audience: service,
        typ: SERVICE_TOKEN_TYP,
        currentDate: this.#now(),
        requiredClaims: ['sub', 'exp', 'iat', 'aud'],
      });
      // A token for several audiences is never issued; refuse one that names more than this service.
      if (Array.isArray(payload.aud) && payload.aud.length !== 1) invalidToken('audience');
      if (payload.use !== use) invalidToken('use');
      return payload;
    } catch (e) {
      if (e instanceof DomainError) throw e;
      const code = (e as { code?: string }).code ?? '';
      invalidToken(code === 'ERR_JWT_EXPIRED' ? 'expired' : code === 'ERR_JWT_CLAIM_VALIDATION_FAILED' ? 'claim' : 'signature');
    }
  }

  /**
   * Verify a service token for `service` (the audience must equal it), then check the session it was
   * issued to is still live: revoking a session, revoking its device or deleting the account kills
   * its outstanding tokens at once, not at expiry.
   */
  async verifyServiceToken(token: unknown, service: unknown): Promise<VerifiedServiceToken> {
    const svc = this.#service(service);
    const payload = await this.#verify(token, svc.name, 'service');
    const accountId = payload.sub as string;
    const sid = payload.sid;
    if (typeof sid !== 'string') invalidToken('claim');
    const s = await this.store.getSession(sid);
    if (!s || s.accountId !== accountId || s.revokedAt) invalidToken('session');
    if ((s.version ?? 1) < this.domain.minSessionVersion) invalidToken('session');
    if (Date.parse(s.expiresAt) <= this.#now().getTime()) invalidToken('session');
    if (!(await this.store.getAccount(accountId))) invalidToken('session');
    if (s.deviceId) {
      const d = await this.store.getDevice(s.deviceId);
      if (!d || d.revokedAt) invalidToken('session');
    }
    return { accountId, sessionId: sid, service: svc.name, expiresAt: new Date((payload.exp as number) * 1000).toISOString() };
  }

  /** What a webhook receiver does with the Bearer token (shown here for tests and the reference receiver). */
  async verifyWebhookToken(token: unknown, service: unknown): Promise<{ accountId: string; deliveryId: string; event: string }> {
    const svc = this.#service(service);
    const payload = await this.#verify(token, svc.name, 'webhook');
    return { accountId: payload.sub as string, deliveryId: String(payload.jti), event: String(payload.evt) };
  }

  async #webhookToken(d: WebhookDeliveryRecord): Promise<string> {
    const iat = Math.floor(this.#now().getTime() / 1000);
    const keys = await this.#activeKeys();
    return new SignJWT({ use: 'webhook', evt: d.event })
      .setProtectedHeader({ alg: ALG, kid: keys.kid, typ: SERVICE_TOKEN_TYP })
      .setIssuer(this.issuer)
      .setSubject(d.accountId)
      .setAudience(d.service)
      .setIssuedAt(iat)
      .setExpirationTime(iat + this.#webhookTtl)
      .setJti(d.id)
      .sign(keys.privateKey);
  }

  // ---------------------------------------------------------------- per-service deletion webhooks

  /** EventSink: on `account.deleted`, queue one delivery per service with a webhook URL. */
  get sink(): EventSink {
    return { emit: (e) => this.#serializeDeliveries(() => this.#onEvent(e)) };
  }

  // A Node timer may tick while the deletion request is performing its first attempt. Keep those
  // operations in order so the timer cannot redeliver the just-enqueued row and lose attempt history.
  #serializeDeliveries<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#deliveryTail.then(run);
    this.#deliveryTail = result.then(() => undefined, () => undefined);
    return result;
  }

  async #onEvent(e: DomainEvent): Promise<void> {
    if (e.type !== 'account.deleted') return;
    const now = this.#now().toISOString();
    const queued: WebhookDeliveryRecord[] = [];
    for (const svc of this.#services.values()) {
      if (!svc.deletionWebhookUrl) continue;
      const d: WebhookDeliveryRecord = {
        id: opaqueId('whk'),
        service: svc.name,
        url: svc.deletionWebhookUrl,
        event: 'account.deleted',
        eventId: e.id,
        accountId: e.accountId,
        createdAt: now,
        state: 'pending',
        attempts: [],
        nextAttemptAt: now,
      };
      await this.store.putDelivery(d);
      queued.push(d);
    }
    if (this.#wh.attemptOnEnqueue) for (const d of queued) await this.#attempt(d);
  }

  async #attempt(d: WebhookDeliveryRecord): Promise<WebhookDeliveryRecord> {
    const at = this.#now();
    let attempt: WebhookAttempt;
    try {
      const res = await this.#fetch(d.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await this.#webhookToken(d)}`,
          'webhook-id': d.id,
          'webhook-timestamp': String(Math.floor(at.getTime() / 1000)),
        },
        body: JSON.stringify({ type: d.event, id: d.id, eventId: d.eventId, accountId: d.accountId, service: d.service, at: d.createdAt }),
        signal: AbortSignal.timeout(this.#wh.timeoutMs),
        redirect: 'manual',
      });
      await res.body?.cancel().catch(() => undefined); // never read or log the receiver's body
      attempt = res.status >= 200 && res.status <= 299 ? { at: at.toISOString(), status: res.status } : { at: at.toISOString(), status: res.status, error: 'http' };
    } catch (err) {
      const name = (err as { name?: string }).name;
      attempt = { at: at.toISOString(), status: null, error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network' };
    }
    const attempts = [...d.attempts, attempt];
    let state: WebhookDeliveryState;
    let nextAttemptAt: string | null = null;
    if (attempt.error === undefined) state = 'delivered';
    else if (!retryable(attempt.status) || attempts.length >= this.#wh.maxAttempts) state = 'failed';
    else {
      state = 'pending';
      const delay = Math.min(this.#wh.baseDelayMs * 2 ** (attempts.length - 1), this.#wh.maxDelayMs);
      nextAttemptAt = new Date(at.getTime() + delay).toISOString();
    }
    const updated: WebhookDeliveryRecord = { ...d, attempts, state, nextAttemptAt };
    await this.store.putDelivery(updated);
    return updated;
  }

  /**
   * Attempt every pending delivery that is due. The host schedules this (Node interval, Workers cron
   * or queue). Receivers dedupe on the `webhook-id` header, so a rare double delivery is harmless.
   */
  async deliverDue(): Promise<DeliveryRunResult> {
    return this.#serializeDeliveries(() => this.#deliverDue());
  }

  async #deliverDue(): Promise<DeliveryRunResult> {
    const due = await this.store.listDeliveries({ state: 'pending', dueBy: this.#now().toISOString() });
    const out: DeliveryRunResult = { attempted: 0, delivered: 0, failed: 0 };
    for (const d of due) {
      const r = await this.#attempt(d);
      out.attempted++;
      if (r.state === 'delivered') out.delivered++;
      if (r.state === 'failed') out.failed++;
    }
    return out;
  }

  /** Delivery log (operator view). Rows carry opaque ids, states and HTTP statuses only. */
  async listDeliveries(filter: { service?: string; accountId?: string; state?: WebhookDeliveryState } = {}): Promise<WebhookDeliveryRecord[]> {
    return this.store.listDeliveries(filter);
  }

  // ---------------------------------------------------------------- per-service key slots

  /** Create or overwrite a slot. A third distinct slot for one service is refused (`key_slots_full`). */
  async putKeySlot(accountId: string, service: unknown, keyName: unknown, keyMaterial: unknown): Promise<KeySlot> {
    const svc = this.#service(service);
    if (typeof keyName !== 'string' || !KEY_NAME.test(keyName)) throw new DomainError('invalid_request', { reason: 'keyName' });
    if (typeof keyMaterial !== 'string' || keyMaterial.length < 16 || keyMaterial.length > 128 || !B64.test(keyMaterial))
      throw new DomainError('invalid_request', { reason: 'keyMaterial' });
    if (!(await this.store.getAccount(accountId))) throw new DomainError('not_found');
    const r = await this.store.putKeySlot(
      { accountId, service: svc.name, keyName, keyMaterial, updatedAt: this.#now().toISOString() },
      MAX_KEY_SLOTS_PER_SERVICE,
    );
    if (!r.ok) throw new DomainError('key_slots_full', { max: MAX_KEY_SLOTS_PER_SERVICE });
    return publicSlot(r.slot);
  }

  async getKeySlot(accountId: string, service: unknown, keyName: unknown): Promise<KeySlot> {
    const svc = this.#service(service);
    if (typeof keyName !== 'string' || !KEY_NAME.test(keyName)) throw new DomainError('not_found');
    const s = await this.store.getKeySlot(accountId, svc.name, keyName);
    if (!s) throw new DomainError('not_found');
    return publicSlot(s);
  }

  async listKeySlots(accountId: string, service?: unknown): Promise<KeySlot[]> {
    const name = service === undefined ? undefined : this.#service(service).name;
    return (await this.store.listKeySlots(accountId, name)).map(publicSlot);
  }

  async deleteKeySlot(accountId: string, service: unknown, keyName: unknown): Promise<void> {
    const svc = this.#service(service);
    if (typeof keyName !== 'string' || !(await this.store.deleteKeySlot(accountId, svc.name, keyName))) throw new DomainError('not_found');
  }
}

function retryable(status: number | null): boolean {
  return status === null || status === 408 || status === 425 || status === 429 || status >= 500 || (status >= 300 && status < 400);
}

function publicSlot({ accountId: _a, ...rest }: KeySlotRecord): KeySlot {
  return rest;
}

/** Fan one EventSink out to several (e.g. the webhook sink plus a file or queue sink). */
export function fanoutSink(...sinks: Array<EventSink | undefined>): EventSink {
  return {
    async emit(e) {
      for (const s of sinks) await s?.emit(e);
    },
  };
}
