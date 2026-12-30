// Agencies, skills and API keys an account syncs between its servers: the account side of the skills and keys
// extensions. Runtime-neutral (Web APIs only).
//
// The unit of a skill is one folder. When two servers write the same skill, the last write wins: a write may carry
// If-Match ("<revision>") and then lands only over that revision (412 with the current copy otherwise), and without it
// it lands unconditionally. Deleted skills and keys stay as tombstones, so a server that was offline cannot bring them
// back. Key values are ciphertext only: the server never sees a plaintext key, and never logs a /v1/keys body.
//
// One SQL implementation (SqlSyncStore) serves both variants over a small SqlRunner: D1 runs each write as one batch,
// the self-hosted variant as one transaction. Every write is a guarded batch: its first statement bumps the account's
// revision and stamps a random write token only when the write may land; every later statement runs only when that
// token is the account's, so the batch applies whole or not at all, with no read-then-write window.
import { SYNC_ACCOUNT_LIMITS } from '@cordis-accounts/contracts';
import type { AgencyList, AgencySummary, KeyList, KeyRecord, Skill, SkillBaseline, SkillFile, SkillList, Vault } from '@cordis-accounts/contracts';
import { DomainError } from './errors.ts';
import type { AccountStore } from './store.ts';
import type { Principal } from './domain.ts';

// ------------------------------------------------------------------------------------------------ wire contract

export const AGENCY_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The skill registry's own rule (isSkillName of @agency-agency/skill): hyphen-separated runs, no leading,
 *  trailing or doubled hyphen. A filesystem provider skips any SKILL.md whose name fails it. */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;
export const KEY_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
/** Key names a client could not address: `.` and `..` are dot segments of the URL path, `vault` is PUT /v1/keys/vault. */
export const KEY_NAMES_RESERVED: readonly string[] = ['.', '..', 'vault'];
export const isKeyName = (name: string): boolean => KEY_NAME.test(name) && !KEY_NAMES_RESERVED.includes(name);
/** The home agency's name. Created explicitly like any other; there is no route that renames or deletes an agency. */
export const MASTER_AGENCY = 'master';

export const SKILL_FILE_MAX_BYTES = 512 * 1024;
/** File text one push may carry (UTF-8 bytes of every file's content). */
export const SKILL_PUSH_MAX_BYTES = 1024 * 1024;
/** Live skill text one account may hold. */
export const ACCOUNT_SKILLS_MAX_BYTES = 4 * 1024 * 1024;
/** The JSON body of a skill push: the push limit plus room for JSON string escapes. */
export const SKILL_BODY_MAX_BYTES = 3 * 1024 * 1024;
/** Files in one skill: one statement each in the write's batch. */
export const SKILL_MAX_FILES = 128;
export const SKILL_PATH_MAX = 255;
/** Decoded ciphertext of one key. */
export const KEY_CT_MAX_BYTES = 16 * 1024;
/** The vault document, as JSON. */
export const VAULT_MAX_BYTES = 16 * 1024;
export const VAULT_MAX_WRAPS = 8;
/** The JSON body of an agency, keys or vault request. */
export const SYNC_SMALL_BODY_MAX_BYTES = 64 * 1024;
/** What one putSkill holds the account to. */
export interface SkillLimits {
  bytes: number;
  skills: number;
  files: number;
}
const SKILL_LIMITS: SkillLimits = { bytes: ACCOUNT_SKILLS_MAX_BYTES, skills: SYNC_ACCOUNT_LIMITS.skills, files: SYNC_ACCOUNT_LIMITS.skill_files };
/** Key names one agency may be assigned. */
export const AGENCY_KEYS_MAX = 256;

// The wire shapes are the contracts package's (packages/contracts/src/sync.ts, emitted as JSON Schemas).
export type { AgencyList, AgencySummary, KeyList, KeyRecord, Skill, SkillBaseline, SkillFile, SkillList, Vault };
export type SkillKind = Skill['kind'];
export type VaultWrap = Vault['wraps'][number];

// ------------------------------------------------------------------------------------------------ storage

/**
 * One SQL statement and its bound parameters. Content always goes in parameters, never into the SQL text. D1's limits
 * (https://developers.cloudflare.com/d1/platform/limits/, read 2026-12-10): 100,000 bytes per SQL statement, 100 bound
 * parameters per query, 2,000,000 bytes per string, BLOB or row, and a batch counts as one query of the per-invocation
 * allowance. The page does not say whether bound values count toward the statement length. In SQLite the statement
 * length limit (SQLITE_MAX_SQL_LENGTH) applies to the SQL text and bound values fall under the string/BLOB limit, and
 * local D1 (workerd) accepts 511 KiB bound file content here; production D1 is not verified. Each file is therefore
 * its own statement with at most nine parameters, its content bound and at most SKILL_FILE_MAX_BYTES.
 */
export interface SqlStatement {
  sql: string;
  parameters: readonly unknown[];
}

/** What SqlSyncStore needs from a database: D1 (batch) or SQLite through Kysely (transaction). */
export interface SqlRunner {
  /** Runs the statements in order as one atomic unit: each one's rows and changed-row count. */
  batch(statements: SqlStatement[]): Promise<Array<{ rows: unknown[]; changes: number }>>;
}

/**
 * The tables, in the order a fresh database creates them. Every primary key starts with the account id. The D1
 * migration (variant-cloudflare/migrations/0002_account_sync.sql) holds the same statements; a test compares them.
 */
export const SYNC_SCHEMA_SQL: readonly string[] = [
  // The account's counters: `revision` counts agency and skill writes, `keys_revision` key and vault writes. A write's
  // new revision is the counter after it, so revisions only grow. `write_token` names the batch that wrote last.
  `CREATE TABLE account_sync (
  account_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL,
  keys_revision INTEGER NOT NULL,
  write_token TEXT
)`,
  `CREATE TABLE account_agencies (
  account_id TEXT NOT NULL,
  agency TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, agency)
)`,
  `CREATE TABLE account_skills (
  account_id TEXT NOT NULL,
  agency TEXT NOT NULL,
  skill TEXT NOT NULL,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL,
  baseline TEXT,
  deleted INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_device TEXT,
  PRIMARY KEY (account_id, agency, skill)
)`,
  `CREATE TABLE account_skill_files (
  account_id TEXT NOT NULL,
  agency TEXT NOT NULL,
  skill TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (account_id, agency, skill, path)
)`,
  `CREATE TABLE account_key_vault (
  account_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE account_keys (
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  alg TEXT NOT NULL,
  iv TEXT NOT NULL,
  ct TEXT NOT NULL,
  deleted INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, name)
)`,
  `CREATE TABLE account_agency_keys (
  account_id TEXT NOT NULL,
  agency TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (account_id, agency, name)
)`,
];

/** The tables of SYNC_SCHEMA_SQL; the account cascade deletes every one of them. */
export const SYNC_TABLES = [
  'account_sync',
  'account_agencies',
  'account_skills',
  'account_skill_files',
  'account_key_vault',
  'account_keys',
  'account_agency_keys',
] as const;

/** The tables whose rows make an account not empty (it holds an agency, a skill, a key or a vault). */
export const SYNC_HOLDING_TABLES = ['account_agencies', 'account_skills', 'account_keys', 'account_key_vault'] as const;

/** A skill as stored: its files carry their content. */
export type StoredSkill = Skill;

/** The storage primitives. Writes answer whether they landed; the domain then reads why one did not. */
export interface SyncStore {
  /** Whether the account holds an agency, a skill, a key or a vault (then it is not empty: no takeover). */
  holds(accountId: string): Promise<boolean>;
  listAgencies(accountId: string): Promise<AgencyList>;
  agencyExists(accountId: string, agency: string): Promise<boolean>;
  /** Lands only if the agency is new and the account has fewer than `max`. */
  createAgency(accountId: string, agency: string, now: string, max: number): Promise<boolean>;
  agencyRevision(accountId: string, agency: string): Promise<number | null>;
  /** Replaces the agency's key names; lands only if the agency exists and every name is a live key. */
  assignKeys(accountId: string, agency: string, names: string[]): Promise<boolean>;
  listSkills(accountId: string, agency: string, content: boolean): Promise<SkillList | null>;
  getSkill(accountId: string, agency: string, skill: string): Promise<Skill | null>;
  /**
   * Writes a live skill with its files (replacing all of the old ones). Lands only if the agency exists, the skill's
   * stored revision is `expected` (null: any; 0: no row), and the account stays within `limits`: its live text, its
   * live files, and, for a skill it has no row of, its skills with tombstones.
   */
  putSkill(accountId: string, skill: Omit<Skill, 'revision' | 'deleted'>, expected: number | null, limits: SkillLimits): Promise<boolean>;
  /** The account's skills (tombstones included) and the files of its live ones. */
  skillTotals(accountId: string): Promise<{ skills: number; files: number }>;
  /** Makes the skill a tombstone (no files). Lands only if it exists and, given `expected`, has that revision. */
  deleteSkill(accountId: string, agency: string, skill: string, expected: number | null, now: string, device: string | null): Promise<boolean>;
  getKeys(accountId: string): Promise<KeyList>;
  /** Lands only if, given `expected`, the account's keys revision is that (0: nothing written yet). */
  putVault(accountId: string, vault: Vault, expected: number | null, now: string): Promise<boolean>;
  /** Lands only if the account has a row of that name (a tombstone counts) or fewer than `max` rows. */
  putKey(accountId: string, key: Pick<KeyRecord, 'name' | 'alg' | 'iv' | 'ct'>, now: string, max: number): Promise<boolean>;
  /** Tombstones a live key and removes it from every agency's assignment. Lands only if the key is live. */
  deleteKey(accountId: string, name: string, now: string): Promise<boolean>;
}

const st = (sql: string, ...parameters: unknown[]): SqlStatement => ({ sql, parameters });
const newToken = () => globalThis.crypto.randomUUID();

interface SkillRow {
  skill: string;
  revision: number;
  kind: string;
  baseline: string | null;
  deleted: number;
  updated_at: string;
  updated_by_device: string | null;
}
interface FileRow {
  skill: string;
  path: string;
  sha256: string;
  bytes: number;
  content?: string;
}

const toSkill = (agency: string, r: SkillRow, files: FileRow[]): Skill => ({
  agency,
  skill: r.skill,
  revision: Number(r.revision),
  kind: r.kind as SkillKind,
  baseline: r.baseline === null ? null : (JSON.parse(r.baseline) as SkillBaseline),
  deleted: Number(r.deleted) === 1,
  updated_at: r.updated_at,
  updated_by_device: r.updated_by_device,
  files: files.map((f) => ({ path: f.path, sha256: f.sha256, bytes: Number(f.bytes), ...(f.content !== undefined ? { content: f.content } : {}) })),
});

/** SyncStore over SQL (SQLite dialect: D1 or node:sqlite). */
export class SqlSyncStore implements SyncStore {
  readonly #db: SqlRunner;
  readonly #accounts: string | null;

  /** `accountTable`: the variant's accounts table, so no row is written for an account deleted meanwhile. */
  constructor(runner: SqlRunner, opts: { accountTable?: string } = {}) {
    this.#db = runner;
    if (opts.accountTable !== undefined && !/^[a-z_]+$/.test(opts.accountTable)) throw new Error('accountTable: a plain table name');
    this.#accounts = opts.accountTable ?? null;
  }

  /** The account's counter row, created at its first agency or key, only while the account exists. */
  #ensureCounters(accountId: string): SqlStatement {
    const exists = this.#accounts ? `EXISTS (SELECT 1 FROM ${this.#accounts} WHERE id = ?)` : '1';
    return st(`INSERT INTO account_sync (account_id, revision, keys_revision, write_token) SELECT ?, 0, 0, NULL WHERE ${exists}
      ON CONFLICT (account_id) DO NOTHING`, accountId, ...(this.#accounts ? [accountId] : []));
  }
  /** The guard every statement after a write's first one carries: that write's token is the account's. */
  static #landed = `EXISTS (SELECT 1 FROM account_sync WHERE account_id = ? AND write_token = ?)`;

  async holds(accountId: string): Promise<boolean> {
    const [r] = await this.#db.batch([
      st(`SELECT ${SYNC_HOLDING_TABLES.map((t) => `EXISTS (SELECT 1 FROM ${t} WHERE account_id = ?)`).join(' OR ')} AS held`,
        ...SYNC_HOLDING_TABLES.map(() => accountId)),
    ]);
    return Number((r.rows[0] as { held: number } | undefined)?.held ?? 0) === 1;
  }

  async listAgencies(accountId: string): Promise<AgencyList> {
    const [counters, agencies, keys] = await this.#db.batch([
      st('SELECT revision, keys_revision FROM account_sync WHERE account_id = ?', accountId),
      st(`SELECT a.agency, a.revision, (SELECT COUNT(*) FROM account_skills s WHERE s.account_id = a.account_id AND s.agency = a.agency AND s.deleted = 0) AS skills
        FROM account_agencies a WHERE a.account_id = ? ORDER BY a.agency`, accountId),
      st('SELECT agency, name FROM account_agency_keys WHERE account_id = ? ORDER BY agency, name', accountId),
    ]);
    const c = counters.rows[0] as { revision: number; keys_revision: number } | undefined;
    const byAgency = new Map<string, string[]>();
    for (const k of keys.rows as Array<{ agency: string; name: string }>) byAgency.set(k.agency, [...(byAgency.get(k.agency) ?? []), k.name]);
    return {
      schema: 1,
      revision: Number(c?.revision ?? 0),
      keysRevision: Number(c?.keys_revision ?? 0),
      agencies: (agencies.rows as Array<{ agency: string; revision: number; skills: number }>).map((a) => ({
        agency: a.agency,
        revision: Number(a.revision),
        skills: Number(a.skills),
        keys: byAgency.get(a.agency) ?? [],
      })),
    };
  }

  async agencyExists(accountId: string, agency: string): Promise<boolean> {
    return (await this.agencyRevision(accountId, agency)) !== null;
  }

  async agencyRevision(accountId: string, agency: string): Promise<number | null> {
    const [r] = await this.#db.batch([st('SELECT revision FROM account_agencies WHERE account_id = ? AND agency = ?', accountId, agency)]);
    const row = r.rows[0] as { revision: number } | undefined;
    return row ? Number(row.revision) : null;
  }

  async createAgency(accountId: string, agency: string, now: string, max: number): Promise<boolean> {
    const token = newToken();
    const res = await this.#db.batch([
      this.#ensureCounters(accountId),
      st(`UPDATE account_sync SET revision = revision + 1, write_token = ? WHERE account_id = ?
        AND NOT EXISTS (SELECT 1 FROM account_agencies WHERE account_id = ? AND agency = ?)
        AND (SELECT COUNT(*) FROM account_agencies WHERE account_id = ?) < ?`, token, accountId, accountId, agency, accountId, max),
      st(`INSERT INTO account_agencies (account_id, agency, revision, created_at)
        SELECT ?, ?, revision, ? FROM account_sync WHERE account_id = ? AND write_token = ?`, accountId, agency, now, accountId, token),
    ]);
    return res[1].changes === 1;
  }

  async assignKeys(accountId: string, agency: string, names: string[]): Promise<boolean> {
    const token = newToken();
    const list = JSON.stringify(names);
    const res = await this.#db.batch([
      st(`UPDATE account_sync SET revision = revision + 1, write_token = ? WHERE account_id = ?
        AND EXISTS (SELECT 1 FROM account_agencies WHERE account_id = ? AND agency = ?)
        AND (SELECT COUNT(*) FROM account_keys WHERE account_id = ? AND deleted = 0 AND name IN (SELECT value FROM json_each(?))) = ?`,
        token, accountId, accountId, agency, accountId, list, names.length),
      st(`DELETE FROM account_agency_keys WHERE account_id = ? AND agency = ? AND ${SqlSyncStore.#landed}`, accountId, agency, accountId, token),
      st(`INSERT INTO account_agency_keys (account_id, agency, name) SELECT ?, ?, value FROM json_each(?) WHERE ${SqlSyncStore.#landed}`,
        accountId, agency, list, accountId, token),
      this.#agencyBump(accountId, agency, token),
    ]);
    return res[0].changes === 1;
  }

  #agencyBump(accountId: string, agency: string, token: string): SqlStatement {
    return st(`UPDATE account_agencies SET revision = (SELECT revision FROM account_sync WHERE account_id = ?)
      WHERE account_id = ? AND agency = ? AND ${SqlSyncStore.#landed}`, accountId, accountId, agency, accountId, token);
  }

  async listSkills(accountId: string, agency: string, content: boolean): Promise<SkillList | null> {
    const [ag, skills, files] = await this.#db.batch([
      st('SELECT revision FROM account_agencies WHERE account_id = ? AND agency = ?', accountId, agency),
      st(`SELECT skill, revision, kind, baseline, deleted, updated_at, updated_by_device FROM account_skills
        WHERE account_id = ? AND agency = ? ORDER BY skill`, accountId, agency),
      st(`SELECT skill, path, sha256, bytes${content ? ', content' : ''} FROM account_skill_files
        WHERE account_id = ? AND agency = ? ORDER BY skill, path`, accountId, agency),
    ]);
    const a = ag.rows[0] as { revision: number } | undefined;
    if (!a) return null;
    const bySkill = new Map<string, FileRow[]>();
    for (const f of files.rows as FileRow[]) bySkill.set(f.skill, [...(bySkill.get(f.skill) ?? []), f]);
    return {
      schema: 1,
      agency,
      revision: Number(a.revision),
      skills: (skills.rows as SkillRow[]).map((r) => toSkill(agency, r, bySkill.get(r.skill) ?? [])),
    };
  }

  async getSkill(accountId: string, agency: string, skill: string): Promise<Skill | null> {
    const [rows, files] = await this.#db.batch([
      st(`SELECT skill, revision, kind, baseline, deleted, updated_at, updated_by_device FROM account_skills
        WHERE account_id = ? AND agency = ? AND skill = ?`, accountId, agency, skill),
      st('SELECT skill, path, sha256, bytes, content FROM account_skill_files WHERE account_id = ? AND agency = ? AND skill = ? ORDER BY path',
        accountId, agency, skill),
    ]);
    const r = rows.rows[0] as SkillRow | undefined;
    return r ? toSkill(agency, r, files.rows as FileRow[]) : null;
  }

  async putSkill(accountId: string, skill: Omit<Skill, 'revision' | 'deleted'>, expected: number | null, limits: SkillLimits): Promise<boolean> {
    const token = newToken();
    const { agency } = skill;
    const bytes = skill.files.reduce((n, f) => n + f.bytes, 0);
    const match = expected === null ? '' : `AND COALESCE((SELECT revision FROM account_skills WHERE account_id = ? AND agency = ? AND skill = ?), 0) = ?`;
    const matchParams = expected === null ? [] : [accountId, agency, skill.skill, expected];
    const landed = SqlSyncStore.#landed;
    const res = await this.#db.batch([
      st(`UPDATE account_sync SET revision = revision + 1, write_token = ? WHERE account_id = ?
        AND EXISTS (SELECT 1 FROM account_agencies WHERE account_id = ? AND agency = ?)
        ${match}
        AND (EXISTS (SELECT 1 FROM account_skills WHERE account_id = ? AND agency = ? AND skill = ?)
          OR (SELECT COUNT(*) FROM account_skills WHERE account_id = ?) < ?)
        AND (SELECT COALESCE(SUM(bytes), 0) + ? <= ? AND COUNT(*) + ? <= ?
          FROM account_skill_files WHERE account_id = ? AND NOT (agency = ? AND skill = ?))`,
        token, accountId, accountId, agency, ...matchParams, accountId, agency, skill.skill, accountId, limits.skills,
        bytes, limits.bytes, skill.files.length, limits.files, accountId, agency, skill.skill),
      st(`DELETE FROM account_skill_files WHERE account_id = ? AND agency = ? AND skill = ? AND ${landed}`, accountId, agency, skill.skill, accountId, token),
      ...skill.files.map((f) =>
        st(`INSERT INTO account_skill_files (account_id, agency, skill, path, sha256, bytes, content) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${landed}`,
          accountId, agency, skill.skill, f.path, f.sha256, f.bytes, f.content ?? '', accountId, token)),
      st(`INSERT INTO account_skills (account_id, agency, skill, revision, kind, baseline, deleted, updated_at, updated_by_device)
        SELECT ?, ?, ?, revision, ?, ?, 0, ?, ? FROM account_sync WHERE account_id = ? AND write_token = ?
        ON CONFLICT (account_id, agency, skill) DO UPDATE SET revision = excluded.revision, kind = excluded.kind, baseline = excluded.baseline,
          deleted = 0, updated_at = excluded.updated_at, updated_by_device = excluded.updated_by_device`,
        accountId, agency, skill.skill, skill.kind, skill.baseline === null ? null : JSON.stringify(skill.baseline), skill.updated_at,
        skill.updated_by_device, accountId, token),
      this.#agencyBump(accountId, agency, token),
    ]);
    return res[0].changes === 1;
  }

  async skillTotals(accountId: string): Promise<{ skills: number; files: number }> {
    const [r] = await this.#db.batch([
      st(`SELECT (SELECT COUNT(*) FROM account_skills WHERE account_id = ?) AS skills,
        (SELECT COUNT(*) FROM account_skill_files WHERE account_id = ?) AS files`, accountId, accountId),
    ]);
    const row = r.rows[0] as { skills: number; files: number };
    return { skills: Number(row.skills), files: Number(row.files) };
  }

  async deleteSkill(accountId: string, agency: string, skill: string, expected: number | null, now: string, device: string | null): Promise<boolean> {
    const token = newToken();
    const match = expected === null ? '' : 'AND revision = ?';
    const landed = SqlSyncStore.#landed;
    const res = await this.#db.batch([
      st(`UPDATE account_sync SET revision = revision + 1, write_token = ? WHERE account_id = ?
        AND EXISTS (SELECT 1 FROM account_skills WHERE account_id = ? AND agency = ? AND skill = ? ${match})`,
        token, accountId, accountId, agency, skill, ...(expected === null ? [] : [expected])),
      st(`DELETE FROM account_skill_files WHERE account_id = ? AND agency = ? AND skill = ? AND ${landed}`, accountId, agency, skill, accountId, token),
      st(`UPDATE account_skills SET revision = (SELECT revision FROM account_sync WHERE account_id = ?), deleted = 1, updated_at = ?, updated_by_device = ?
        WHERE account_id = ? AND agency = ? AND skill = ? AND ${landed}`, accountId, now, device, accountId, agency, skill, accountId, token),
      this.#agencyBump(accountId, agency, token),
    ]);
    return res[0].changes === 1;
  }

  async getKeys(accountId: string): Promise<KeyList> {
    const [counters, vault, keys] = await this.#db.batch([
      st('SELECT keys_revision FROM account_sync WHERE account_id = ?', accountId),
      st('SELECT data FROM account_key_vault WHERE account_id = ?', accountId),
      st('SELECT name, revision, alg, iv, ct, deleted, updated_at FROM account_keys WHERE account_id = ? ORDER BY name', accountId),
    ]);
    const c = counters.rows[0] as { keys_revision: number } | undefined;
    const v = vault.rows[0] as { data: string } | undefined;
    return {
      schema: 1,
      revision: Number(c?.keys_revision ?? 0),
      vault: v ? (JSON.parse(v.data) as Vault) : null,
      keys: (keys.rows as Array<Omit<KeyRecord, 'deleted'> & { deleted: number }>).map((k) => ({
        name: k.name,
        revision: Number(k.revision),
        alg: k.alg,
        iv: k.iv,
        ct: k.ct,
        deleted: Number(k.deleted) === 1,
        updated_at: k.updated_at,
      })),
    };
  }

  async putVault(accountId: string, vault: Vault, expected: number | null, now: string): Promise<boolean> {
    const token = newToken();
    const res = await this.#db.batch([
      this.#ensureCounters(accountId),
      st(`UPDATE account_sync SET keys_revision = keys_revision + 1, write_token = ? WHERE account_id = ? ${expected === null ? '' : 'AND keys_revision = ?'}`,
        token, accountId, ...(expected === null ? [] : [expected])),
      st(`INSERT INTO account_key_vault (account_id, revision, data, updated_at) SELECT ?, keys_revision, ?, ? FROM account_sync WHERE account_id = ? AND write_token = ?
        ON CONFLICT (account_id) DO UPDATE SET revision = excluded.revision, data = excluded.data, updated_at = excluded.updated_at`,
        accountId, JSON.stringify(vault), now, accountId, token),
    ]);
    return res[1].changes === 1;
  }

  async putKey(accountId: string, key: Pick<KeyRecord, 'name' | 'alg' | 'iv' | 'ct'>, now: string, max: number): Promise<boolean> {
    const token = newToken();
    const res = await this.#db.batch([
      this.#ensureCounters(accountId),
      st(`UPDATE account_sync SET keys_revision = keys_revision + 1, write_token = ? WHERE account_id = ?
        AND (EXISTS (SELECT 1 FROM account_keys WHERE account_id = ? AND name = ?) OR (SELECT COUNT(*) FROM account_keys WHERE account_id = ?) < ?)`,
        token, accountId, accountId, key.name, accountId, max),
      st(`INSERT INTO account_keys (account_id, name, revision, alg, iv, ct, deleted, updated_at)
        SELECT ?, ?, keys_revision, ?, ?, ?, 0, ? FROM account_sync WHERE account_id = ? AND write_token = ?
        ON CONFLICT (account_id, name) DO UPDATE SET revision = excluded.revision, alg = excluded.alg, iv = excluded.iv, ct = excluded.ct,
          deleted = 0, updated_at = excluded.updated_at`,
        accountId, key.name, key.alg, key.iv, key.ct, now, accountId, token),
    ]);
    return res[1].changes === 1;
  }

  async deleteKey(accountId: string, name: string, now: string): Promise<boolean> {
    const token = newToken();
    const landed = SqlSyncStore.#landed;
    const res = await this.#db.batch([
      st(`UPDATE account_sync SET keys_revision = keys_revision + 1, write_token = ? WHERE account_id = ?
        AND EXISTS (SELECT 1 FROM account_keys WHERE account_id = ? AND name = ? AND deleted = 0)`, token, accountId, accountId, name),
      st(`UPDATE account_keys SET revision = (SELECT keys_revision FROM account_sync WHERE account_id = ?), deleted = 1, iv = '', ct = '', updated_at = ?
        WHERE account_id = ? AND name = ? AND ${landed}`, accountId, now, accountId, name, accountId, token),
      st(`DELETE FROM account_agency_keys WHERE account_id = ? AND name = ? AND ${landed}`, accountId, name, accountId, token),
    ]);
    return res[0].changes === 1;
  }
}

// ------------------------------------------------------------------------------------------------ validation

type Refusal = 'invalid_agency' | 'invalid_skill' | 'invalid_key';
const refuse = (code: Refusal, check: string): never => {
  throw new DomainError(code, { check });
};
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (v: Record<string, unknown>, allowed: readonly string[], code: Refusal) => {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) refuse(code, 'field');
};

export function checkAgencyName(agency: string): void {
  if (!AGENCY_NAME.test(agency)) refuse('invalid_agency', 'name');
}
export function checkSkillName(skill: string): void {
  if (skill.length > SKILL_NAME_MAX || !SKILL_NAME.test(skill) || skill === 'synced' || skill.startsWith('anthropic-skills')) {
    refuse('invalid_skill', 'name');
  }
}
export function checkKeyName(name: string): void {
  if (!isKeyName(name)) refuse('invalid_key', 'name');
}

/** A relative path inside the skill folder: no `..` or `.` segment, no leading `/`, no backslash or control
 *  character, no lone surrogate (in UTF-8 each becomes the same replacement character, so two paths would collide). */
export function checkSkillPath(path: unknown): string {
  if (typeof path !== 'string' || path.length === 0 || path.length > SKILL_PATH_MAX) return refuse('invalid_skill', 'path');
  if (!path.isWellFormed() || path.startsWith('/') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) return refuse('invalid_skill', 'path');
  if (path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return refuse('invalid_skill', 'path');
  return path;
}

const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
/** Decoded length of a base64 (or base64url) string, or null when it is not one. */
function base64Bytes(v: unknown): number | null {
  if (typeof v !== 'string' || v.length === 0 || !BASE64.test(v)) return null;
  const pad = v.endsWith('==') ? 2 : v.endsWith('=') ? 1 : 0;
  if (pad > 0 && v.length % 4 !== 0) return null;
  return Math.floor(((v.length - pad) * 3) / 4);
}

const GITHUB_SOURCE = /^github:[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}@[0-9a-f]{7,64}$/;

async function sha256Hex(text: string): Promise<{ hex: string; bytes: number }> {
  const data = new TextEncoder().encode(text);
  const d = await globalThis.crypto.subtle.digest('SHA-256', data);
  return { hex: [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''), bytes: data.byteLength };
}

const tooLarge = (limit: string, max: number): never => {
  throw new DomainError('payload_too_large', { limit, max });
};

/** Checks a pushed skill against the contract and its limits; answers it with each file's digest and size. */
export async function checkSkillBody(agency: string, skill: string, body: unknown): Promise<Pick<Skill, 'kind' | 'baseline' | 'files'>> {
  if (!isRecord(body)) return refuse('invalid_skill', 'body');
  onlyKeys(body, ['agency', 'skill', 'revision', 'kind', 'baseline', 'deleted', 'updated_at', 'updated_by_device', 'files'], 'invalid_skill');
  if (body.agency !== agency) refuse('invalid_skill', 'agency');
  if (body.skill !== skill) refuse('invalid_skill', 'skill');
  if (body.deleted !== undefined && body.deleted !== false) refuse('invalid_skill', 'deleted');
  const kind = body.kind;
  if (kind !== 'authored' && kind !== 'override') return refuse('invalid_skill', 'kind');
  let baseline: SkillBaseline | null = null;
  if (body.baseline !== null && body.baseline !== undefined) {
    const b = body.baseline;
    if (!isRecord(b)) return refuse('invalid_skill', 'baseline');
    onlyKeys(b, ['extension', 'source', 'path'], 'invalid_skill');
    if (typeof b.extension !== 'string' || b.extension.length === 0 || b.extension.length > 214 || /[\u0000-\u001f\u007f]/.test(b.extension))
      refuse('invalid_skill', 'baseline');
    if (typeof b.source !== 'string' || !GITHUB_SOURCE.test(b.source)) refuse('invalid_skill', 'baseline');
    baseline = { extension: b.extension as string, source: b.source as string, path: checkSkillPath(b.path) };
  }
  // An override shadows an extension's baseline; an authored skill has none.
  if ((kind === 'override') !== (baseline !== null)) refuse('invalid_skill', 'baseline');
  const files = body.files;
  if (!Array.isArray(files) || files.length === 0) return refuse('invalid_skill', 'files');
  if (files.length > SKILL_MAX_FILES) tooLarge('files', SKILL_MAX_FILES);
  const seen = new Set<string>();
  const out: SkillFile[] = [];
  let total = 0;
  for (const f of files) {
    if (!isRecord(f)) return refuse('invalid_skill', 'file');
    onlyKeys(f, ['path', 'sha256', 'bytes', 'content'], 'invalid_skill');
    const path = checkSkillPath(f.path);
    if (seen.has(path)) refuse('invalid_skill', 'duplicate_path');
    seen.add(path);
    const content = f.content;
    if (typeof content !== 'string') return refuse('invalid_skill', 'content');
    // UTF-8 text only: binaries are refused, never dropped.
    if (content.includes('\u0000') || !content.isWellFormed()) refuse('invalid_skill', 'binary');
    const { hex, bytes } = await sha256Hex(content);
    if (bytes > SKILL_FILE_MAX_BYTES) tooLarge('file', SKILL_FILE_MAX_BYTES);
    if (f.sha256 !== undefined && f.sha256 !== hex) refuse('invalid_skill', 'sha256');
    if (f.bytes !== undefined && f.bytes !== bytes) refuse('invalid_skill', 'bytes');
    total += bytes;
    if (total > SKILL_PUSH_MAX_BYTES) tooLarge('push', SKILL_PUSH_MAX_BYTES);
    out.push({ path, sha256: hex, bytes, content });
  }
  // No disk holds a file `a` and a file `a/b`.
  for (const path of seen)
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) if (seen.has(path.slice(0, i))) refuse('invalid_skill', 'path_conflict');
  if (!seen.has('SKILL.md')) refuse('invalid_skill', 'skill_md');
  out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  return { kind, baseline, files: out };
}

/** Checks a vault: passphrase wraps in full, the reserved `server` kind refused, other kinds kept as they are. */
export function checkVault(body: unknown): Vault {
  if (!isRecord(body)) return refuse('invalid_key', 'vault');
  onlyKeys(body, ['schema', 'wraps'], 'invalid_key');
  if (body.schema !== 1) refuse('invalid_key', 'schema');
  if (JSON.stringify(body).length > VAULT_MAX_BYTES) tooLarge('vault', VAULT_MAX_BYTES);
  const wraps = body.wraps;
  if (!Array.isArray(wraps) || wraps.length === 0 || wraps.length > VAULT_MAX_WRAPS) return refuse('invalid_key', 'wraps');
  for (const w of wraps) {
    if (!isRecord(w) || typeof w.kind !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(w.kind)) return refuse('invalid_key', 'wrap');
    if (w.kind === 'server') refuse('invalid_key', 'wrap_reserved');
    if (w.kind !== 'passphrase') continue;
    onlyKeys(w, ['kind', 'kdf', 'alg', 'iv', 'ct'], 'invalid_key');
    const kdf = w.kdf;
    if (!isRecord(kdf) || kdf.name !== 'scrypt') return refuse('invalid_key', 'kdf');
    onlyKeys(kdf, ['name', 'N', 'r', 'p', 'salt'], 'invalid_key');
    for (const n of [kdf.N, kdf.r, kdf.p]) if (!Number.isSafeInteger(n) || (n as number) < 1) refuse('invalid_key', 'kdf');
    if (base64Bytes(kdf.salt) === null) refuse('invalid_key', 'kdf');
    if (w.alg !== 'A256GCM') refuse('invalid_key', 'alg');
    if (base64Bytes(w.iv) === null || base64Bytes(w.ct) === null) refuse('invalid_key', 'wrap');
  }
  return { schema: 1, wraps: wraps as VaultWrap[] };
}

/** Checks a key record: AES-256-GCM ciphertext, a 12-byte IV, at most KEY_CT_MAX_BYTES. */
export function checkKeyBody(name: string, body: unknown): Pick<KeyRecord, 'name' | 'alg' | 'iv' | 'ct'> {
  if (!isRecord(body)) return refuse('invalid_key', 'body');
  onlyKeys(body, ['name', 'revision', 'alg', 'iv', 'ct', 'deleted', 'updated_at'], 'invalid_key');
  if (body.name !== name) refuse('invalid_key', 'name');
  if (body.deleted !== undefined && body.deleted !== false) refuse('invalid_key', 'deleted');
  if (body.alg !== 'A256GCM') refuse('invalid_key', 'alg');
  if (base64Bytes(body.iv) !== 12) refuse('invalid_key', 'iv');
  const ct = base64Bytes(body.ct);
  if (ct === null) return refuse('invalid_key', 'ct');
  if (ct > KEY_CT_MAX_BYTES) tooLarge('ct', KEY_CT_MAX_BYTES);
  return { name, alg: 'A256GCM', iv: body.iv as string, ct: body.ct as string };
}

/**
 * The If-Match header as a revision: null when absent (last write wins); `"<n>"` otherwise. `W/"<n>"` is the same
 * revision: a proxy that compresses an answer may weaken its ETag, and the number alone names the stored copy.
 */
export function parseIfMatch(header: string | null | undefined): number | null {
  if (header === null || header === undefined) return null;
  const n = Number(/^(?:W\/)?"(0|[1-9][0-9]{0,15})"$/.exec(header.trim())?.[1] ?? Number.NaN);
  if (!Number.isSafeInteger(n)) throw new DomainError('invalid_request', { reason: 'if_match' });
  return n;
}

// ------------------------------------------------------------------------------------------------ operations

/** A write that did not land because of If-Match: the current copy goes back with the 412. */
export type Written<T> = { written: true; value: T } | { written: false; current: T | null };

const withoutContent = (s: Skill): Skill => ({ ...s, files: s.files.map(({ content: _c, ...f }) => f) });

/**
 * The account's agencies, skills and keys, over a SyncStore. The account always comes from the session (the
 * principal), never from a body. Only a server's own credential writes; reads are open to the account's sessions.
 */
export class AccountSync {
  readonly #store: AccountStore;
  readonly #sync: SyncStore;
  readonly #clock: () => Date;

  constructor(store: AccountStore, sync: SyncStore, clock: () => Date) {
    this.#store = store;
    this.#sync = sync;
    this.#clock = clock;
  }

  #now(): string {
    return this.#clock().toISOString();
  }
  async #device(p: Principal): Promise<string | null> {
    return (await this.#store.findDeviceBySession(p.sessionId))?.id ?? null;
  }
  #writer(p: Principal): void {
    if (p.kind !== 'device') throw new DomainError('device_session_required');
  }

  listAgencies(accountId: string): Promise<AgencyList> {
    return this.#sync.listAgencies(accountId);
  }

  /** Whether the account holds an agency, a skill, a key or a vault. */
  holds(accountId: string): Promise<boolean> {
    return this.#sync.holds(accountId);
  }

  /** Explicit, idempotent creation; `created` is false when the agency was there already. */
  async createAgency(p: Principal, agency: string, body: unknown): Promise<{ created: boolean; agency: string; revision: number }> {
    this.#writer(p);
    checkAgencyName(agency);
    if (!isRecord(body)) return refuse('invalid_agency', 'body');
    onlyKeys(body, ['schema', 'agency'], 'invalid_agency');
    if (body.schema !== 1) refuse('invalid_agency', 'schema');
    if (body.agency !== agency) refuse('invalid_agency', 'agency');
    const max = SYNC_ACCOUNT_LIMITS.agencies;
    const created = await this.#sync.createAgency(p.accountId, agency, this.#now(), max);
    const revision = await this.#sync.agencyRevision(p.accountId, agency);
    if (revision === null) {
      if ((await this.#sync.listAgencies(p.accountId)).agencies.length >= max) tooLarge('agencies', max);
      throw new DomainError('not_found');
    }
    return { created, agency, revision };
  }

  /** Replaces the key names the agency may use. Every name must be a key the account holds and has not deleted. */
  async assignKeys(p: Principal, agency: string, body: unknown): Promise<{ agency: string; revision: number }> {
    this.#writer(p);
    checkAgencyName(agency);
    if (!isRecord(body)) return refuse('invalid_agency', 'body');
    onlyKeys(body, ['schema', 'agency', 'keys'], 'invalid_agency');
    if (body.schema !== 1) refuse('invalid_agency', 'schema');
    if (body.agency !== agency) refuse('invalid_agency', 'agency');
    if (!Array.isArray(body.keys) || body.keys.length > AGENCY_KEYS_MAX) return refuse('invalid_agency', 'keys');
    for (const k of body.keys) if (typeof k !== 'string' || !isKeyName(k)) refuse('invalid_agency', 'keys');
    const names = [...new Set(body.keys as string[])].sort();
    if (!(await this.#sync.assignKeys(p.accountId, agency, names))) {
      if (!(await this.#sync.agencyExists(p.accountId, agency))) throw new DomainError('agency_unknown');
      throw new DomainError('key_unknown');
    }
    const revision = await this.#sync.agencyRevision(p.accountId, agency);
    return { agency, revision: revision ?? 0 };
  }

  async listSkills(accountId: string, agency: string, content: boolean): Promise<SkillList> {
    checkAgencyName(agency);
    const list = await this.#sync.listSkills(accountId, agency, content);
    if (!list) throw new DomainError('agency_unknown');
    return list;
  }

  /** One skill with its content; a deleted one is its tombstone. */
  async getSkill(accountId: string, agency: string, skill: string): Promise<Skill> {
    checkAgencyName(agency);
    checkSkillName(skill);
    const s = await this.#sync.getSkill(accountId, agency, skill);
    if (!s) {
      if (!(await this.#sync.agencyExists(accountId, agency))) throw new DomainError('agency_unknown');
      throw new DomainError('not_found');
    }
    return s;
  }

  /** Writes a skill. Without If-Match the last write wins; with it, a 412 carries the current copy. */
  async putSkill(p: Principal, agency: string, skill: string, ifMatch: string | null | undefined, body: unknown): Promise<Written<Skill>> {
    this.#writer(p);
    checkAgencyName(agency);
    checkSkillName(skill);
    const expected = parseIfMatch(ifMatch);
    const checked = await checkSkillBody(agency, skill, body);
    const record = { agency, skill, ...checked, updated_at: this.#now(), updated_by_device: await this.#device(p) };
    if (await this.#sync.putSkill(p.accountId, record, expected, SKILL_LIMITS)) {
      const written = await this.#sync.getSkill(p.accountId, agency, skill);
      if (!written) throw new DomainError('not_found');
      return { written: true, value: withoutContent(written) };
    }
    // Why it did not land: no such agency, another revision, or one of the account's limits.
    if (!(await this.#sync.agencyExists(p.accountId, agency))) throw new DomainError('agency_unknown');
    const current = await this.#sync.getSkill(p.accountId, agency, skill);
    if (expected !== null && (current?.revision ?? 0) !== expected) return { written: false, current };
    const totals = await this.#sync.skillTotals(p.accountId);
    if (!current && totals.skills >= SKILL_LIMITS.skills) tooLarge('skills', SKILL_LIMITS.skills);
    if (totals.files - (current?.files.length ?? 0) + record.files.length > SKILL_LIMITS.files) tooLarge('skill_files', SKILL_LIMITS.files);
    return tooLarge('account', SKILL_LIMITS.bytes);
  }

  /** Deletes a skill: its tombstone (no files) stays, so a server that was offline cannot bring it back. */
  async deleteSkill(p: Principal, agency: string, skill: string, ifMatch: string | null | undefined): Promise<Written<Skill>> {
    this.#writer(p);
    checkAgencyName(agency);
    checkSkillName(skill);
    const expected = parseIfMatch(ifMatch);
    if (await this.#sync.deleteSkill(p.accountId, agency, skill, expected, this.#now(), await this.#device(p))) {
      const gone = await this.#sync.getSkill(p.accountId, agency, skill);
      if (!gone) throw new DomainError('not_found');
      return { written: true, value: gone };
    }
    const current = await this.#sync.getSkill(p.accountId, agency, skill);
    if (!current) {
      if (!(await this.#sync.agencyExists(p.accountId, agency))) throw new DomainError('agency_unknown');
      throw new DomainError('not_found');
    }
    return { written: false, current };
  }

  async getKeys(p: Principal): Promise<KeyList> {
    this.#writer(p);
    return this.#sync.getKeys(p.accountId);
  }

  /** Writes the vault (the wrapped account data key). If-Match names the keys revision it was read at. */
  async putVault(p: Principal, ifMatch: string | null | undefined, body: unknown): Promise<Written<KeyList>> {
    this.#writer(p);
    const expected = parseIfMatch(ifMatch);
    const vault = checkVault(body);
    const landed = await this.#sync.putVault(p.accountId, vault, expected, this.#now());
    const now = await this.#sync.getKeys(p.accountId);
    return landed ? { written: true, value: now } : { written: false, current: now };
  }

  /** Writes one key's ciphertext (last write wins). */
  async putKey(p: Principal, name: string, body: unknown): Promise<{ revision: number }> {
    this.#writer(p);
    checkKeyName(name);
    const key = checkKeyBody(name, body);
    const max = SYNC_ACCOUNT_LIMITS.keys;
    const landed = await this.#sync.putKey(p.accountId, key, this.#now(), max);
    const keys = await this.#sync.getKeys(p.accountId);
    if (!landed) {
      if (keys.keys.length >= max) tooLarge('keys', max);
      throw new DomainError('not_found');
    }
    return { revision: keys.revision };
  }

  /** Tombstones a key and takes it out of every agency's assignment. Deleting a deleted key changes nothing. */
  async deleteKey(p: Principal, name: string): Promise<{ revision: number }> {
    this.#writer(p);
    checkKeyName(name);
    const landed = await this.#sync.deleteKey(p.accountId, name, this.#now());
    const keys = await this.#sync.getKeys(p.accountId);
    if (!landed && !keys.keys.some((k) => k.name === name)) throw new DomainError('not_found');
    return { revision: keys.revision };
  }
}
