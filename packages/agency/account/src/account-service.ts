// Donors: packages/agency/commands/src/registry.ts and packages/credentials/authorization/src/index.ts (a service and an event of agency's core declared on `@deepseek-ai/cordis`'s `Context` and `Events`); service-client.ts beside this file (`putPlugins`: a 412, 413 or 422 read into a result, not thrown; a 401 of the service's own codes signs out, any other 401 is something in between).
// Changed: new file. The narrow account seam for sibling plugins (the skills and keys plugins): the Cordis service `account`, which reaches only the account's agencies, their skills and its keys (`/v1/agencies*`, `/v1/keys*`) with this server's credential, which stays in the account plugin. Each call resolves to one result (`AccountResult`), never throws for an answer of the service, and refuses a name that could leave those paths before any request. The event `account/check` tells the siblings when to pull.
// The account seam: `ctx.account` and the `account/check` event. A sibling declares the structural type below (or imports it) and
// injects `account` optionally (`ctx.inject(['account'], ...)`), so it still loads in a core without the account plugin.
import type { AccountHost } from './host.ts';
import { NO_CODE, ServiceClient } from './service-client.ts';

/** The event the account plugin emits when the account may have changed: once the start has restored a registered session, after each sign-in that registers this server, after each heartbeat the service answers. */
export const ACCOUNT_CHECK = 'account/check';

/** What one call of the seam resolves to. `body` is the service's JSON as it came: the caller reads the fields it needs. */
export type AccountResult =
  | { status: 'ok'; etag?: string; body: unknown }
  | { status: 'not-modified' }
  | { status: 'stale'; current: unknown }
  | { status: 'refused'; code: string; check?: string }
  | { status: 'too-large'; limit: unknown }
  | { status: 'signed-out' }
  | { status: 'unreachable'; message: string };

/** An ETag as the service sent it (`"3"`, `"3.5"`), or a revision number, which is sent quoted. */
export type EntityTag = string | number;

/** The Cordis service `account` (`ctx.account`): this server's sign-in and the account's agencies, skills and keys. */
export interface AccountService {
  /**
   * Whether this server is signed in, to which account, as whom and as which device. Never the token. `accountId` is always
   * there while signed in and names one account for good; `identity` does not (an account deleted and made again has the same
   * login), so a sibling keeps its ETags and revisions under `accountId`.
   */
  state(): { signedIn: boolean; accountId?: string; identity?: string; deviceId?: string };
  agencies: {
    /** `GET /v1/agencies`, with `If-None-Match` when `etag` is given. */
    list(etag?: EntityTag): Promise<AccountResult>;
    /** `PUT /v1/agencies/{agency}`: create it (idempotent). */
    create(agency: string): Promise<AccountResult>;
    /** `PUT /v1/agencies/{agency}/keys`: the names of the keys the agency may use. */
    assignKeys(agency: string, names: readonly string[]): Promise<AccountResult>;
    /** `GET /v1/agencies/{agency}/skills`, with `?content=1` and `If-None-Match` when asked. */
    skills(agency: string, opts?: { content?: boolean; etag?: EntityTag }): Promise<AccountResult>;
    /** `GET /v1/agencies/{agency}/skills/{skill}`, with its content. */
    skill(agency: string, name: string): Promise<AccountResult>;
    /** `PUT /v1/agencies/{agency}/skills/{skill}`; `If-Match` only when given (last write wins otherwise). */
    putSkill(agency: string, name: string, body: unknown, ifMatch?: EntityTag): Promise<AccountResult>;
    /** `DELETE /v1/agencies/{agency}/skills/{skill}`; `If-Match` only when given. */
    deleteSkill(agency: string, name: string, ifMatch?: EntityTag): Promise<AccountResult>;
  };
  keys: {
    /** `GET /v1/keys`, with `If-None-Match` when `etag` is given. */
    list(etag?: EntityTag): Promise<AccountResult>;
    /** `PUT /v1/keys/vault`; `If-Match` only when given. */
    putVault(vault: unknown, ifMatch?: EntityTag): Promise<AccountResult>;
    /** `PUT /v1/keys/{name}`: one key's ciphertext record. */
    put(name: string, record: unknown): Promise<AccountResult>;
    /** `DELETE /v1/keys/{name}`. */
    remove(name: string): Promise<AccountResult>;
  };
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    account: AccountService;
  }
  interface Events {
    /**
     * The account may have changed: the sibling plugins pull what they keep on it. No argument.
     * @mode emit
     */
    'account/check'(): void;
  }
}

/** The names that go in a path, as the wire contract writes them. A key named `vault`, `.` or `..` would reach another path. */
const AGENCY = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The skill registry's rule (isSkillName of `@agency-agency/skill`) with the wire contract's cap of 64 characters. */
const SKILL = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const RESERVED_KEYS = new Set(['.', '..', 'vault']);

/** An entity tag as a header value: printable, no space, quoted when the caller gave a bare token. */
function entityTag(tag: EntityTag): string | null {
  const text = typeof tag === 'number' ? (Number.isSafeInteger(tag) && tag >= 0 ? String(tag) : '') : tag;
  if (text === '*' || /^(?:W\/)?"[\x21\x23-\x7e]{0,128}"$/.test(text)) return text;
  return /^[\x21\x23-\x7e]{1,128}$/.test(text) ? `"${text}"` : null;
}

const UNREACHABLE = 'The account service did not answer. This server keeps working without it; the next check tries again.';
const UNREGISTERED = 'This server has not registered with the account yet; the next heartbeat registers it.';
const FOREIGN = 'Something that is not the account service answered. This server keeps working without it; the next check tries again.';

/**
 * Read one answer of the service into a result: 2xx `ok` (with the ETag), 304 `not-modified`, 412 `stale` (the `current` it names),
 * 413 `too-large` (the `limit` it names), another 4xx with the service's code `refused` (and its `check`); a 5xx, a 429, a 4xx
 * whose body carries no code of the service's, and a 2xx whose body is not a JSON object are `unreachable`.
 */
export function resultOf(answer: { status: number; json: unknown; etag: string | null }): AccountResult {
  const { status, json, etag } = answer;
  const body = json !== null && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  if (status === 304) return { status: 'not-modified' };
  if (status >= 200 && status < 300) return body ? { status: 'ok', ...(etag ? { etag } : {}), body } : { status: 'unreachable', message: FOREIGN };
  if (status === 412) return { status: 'stale', current: body?.current ?? null };
  if (status === 413) return { status: 'too-large', limit: body?.limit ?? null };
  if (status === 429) return { status: 'unreachable', message: 'The account service is limiting requests from this server; the next check tries again.' };
  const code = ServiceClient.code(json);
  if (status >= 500 || status < 400 || code === NO_CODE) return { status: 'unreachable', message: status >= 500 ? UNREACHABLE : FOREIGN };
  return { status: 'refused', code, ...(typeof body?.check === 'string' ? { check: body.check } : {}) };
}

/**
 * The service `account` over the host: every request goes through `host.seamRequest`, which holds the token.
 * @param host - the account plugin's host.
 * @returns a frozen object that holds no credential.
 */
export function accountService(host: AccountHost): AccountService {
  /** A request refused here, before it is made: a name that is not the wire contract's (`invalid_name`), or an entity tag that cannot be a header (`invalid_etag`). */
  const refused = (check: string): AccountResult => ({ status: 'refused', code: check.startsWith('if-') ? 'invalid_etag' : 'invalid_name', check });
  const request = async (method: 'GET' | 'PUT' | 'DELETE', path: string, opts: { body?: unknown; ifMatch?: EntityTag; ifNoneMatch?: EntityTag } = {}): Promise<AccountResult> => {
    const ifMatch = opts.ifMatch === undefined ? undefined : entityTag(opts.ifMatch);
    const ifNoneMatch = opts.ifNoneMatch === undefined ? undefined : entityTag(opts.ifNoneMatch);
    if (ifMatch === null) return refused('if-match');
    if (ifNoneMatch === null) return refused('if-none-match');
    const answer = await host.seamRequest(method, path, { ...(opts.body !== undefined ? { body: opts.body } : {}), ...(ifMatch !== undefined ? { ifMatch } : {}), ...(ifNoneMatch !== undefined ? { ifNoneMatch } : {}) });
    if (answer === 'signed-out') return { status: 'signed-out' };
    if (answer === 'unregistered') return { status: 'unreachable', message: UNREGISTERED };
    if (answer === 'unreachable') return { status: 'unreachable', message: UNREACHABLE };
    return resultOf(answer);
  };
  const agencyPath = (agency: string) => (AGENCY.test(agency) ? `/v1/agencies/${agency}` : null);
  const skillPath = (agency: string, name: string) => (AGENCY.test(agency) && SKILL.test(name) ? `/v1/agencies/${agency}/skills/${name}` : null);
  const keyPath = (name: string) => (KEY.test(name) && !RESERVED_KEYS.has(name) ? `/v1/keys/${name}` : null);
  const service: AccountService = {
    state: () => host.seamState(),
    agencies: Object.freeze({
      list: (etag?: EntityTag) => request('GET', '/v1/agencies', { ifNoneMatch: etag }),
      create: async (agency: string) => {
        const path = agencyPath(agency);
        return path ? request('PUT', path, { body: { schema: 1, agency } }) : refused('agency');
      },
      assignKeys: async (agency: string, names: readonly string[]) => {
        const path = agencyPath(agency);
        return path ? request('PUT', `${path}/keys`, { body: { schema: 1, agency, keys: [...names] } }) : refused('agency');
      },
      skills: async (agency: string, opts: { content?: boolean; etag?: EntityTag } = {}) => {
        const path = agencyPath(agency);
        return path ? request('GET', `${path}/skills${opts.content ? '?content=1' : ''}`, { ifNoneMatch: opts.etag }) : refused('agency');
      },
      skill: async (agency: string, name: string) => {
        const path = skillPath(agency, name);
        return path ? request('GET', path) : refused(AGENCY.test(agency) ? 'skill' : 'agency');
      },
      putSkill: async (agency: string, name: string, body: unknown, ifMatch?: EntityTag) => {
        const path = skillPath(agency, name);
        return path ? request('PUT', path, { body, ifMatch }) : refused(AGENCY.test(agency) ? 'skill' : 'agency');
      },
      deleteSkill: async (agency: string, name: string, ifMatch?: EntityTag) => {
        const path = skillPath(agency, name);
        return path ? request('DELETE', path, { ifMatch }) : refused(AGENCY.test(agency) ? 'skill' : 'agency');
      },
    }),
    keys: Object.freeze({
      list: (etag?: EntityTag) => request('GET', '/v1/keys', { ifNoneMatch: etag }),
      putVault: (vault: unknown, ifMatch?: EntityTag) => request('PUT', '/v1/keys/vault', { body: vault, ifMatch }),
      put: async (name: string, record: unknown) => {
        const path = keyPath(name);
        return path ? request('PUT', path, { body: record }) : refused('key');
      },
      remove: async (name: string) => {
        const path = keyPath(name);
        return path ? request('DELETE', path) : refused('key');
      },
    }),
  };
  return Object.freeze(service);
}
