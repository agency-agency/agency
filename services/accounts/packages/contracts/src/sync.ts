// Agencies, skills and API keys an account syncs between its servers. The account always comes from the session,
// never from a body. Responses of:
//   GET  /v1/agencies                              AgencyList, ETag "<revision>.<keysRevision>" (If-None-Match: 304)
//   PUT  /v1/agencies/{agency}                     AgencyPut -> AgencyRevision, 201 when created, 200 when there
//   PUT  /v1/agencies/{agency}/keys                AgencyKeysPut -> AgencyRevision (names: live keys only, else 422)
//   GET  /v1/agencies/{agency}/skills[?content=1]  SkillList, ETag "<revision>" ("<revision>+content" with content)
//   GET  /v1/agencies/{agency}/skills/{skill}      Skill with content, ETag "<revision>"
//   PUT  /v1/agencies/{agency}/skills/{skill}      SkillPut [If-Match "<revision>", "0": absent] -> Skill without content
//                                                  | 412 {error, current: Skill|null} | 413 {limit, max} | 422 {check}
//   DELETE /v1/agencies/{agency}/skills/{skill}    [If-Match] -> the tombstone Skill (deleted, no files) | 412
//   GET  /v1/keys                                  KeyList, ETag "<revision>"
//   PUT  /v1/keys/vault                            Vault [If-Match "<keys revision>"] -> KeysRevision | 412 {current: KeyList}
//   PUT  /v1/keys/{name}                           KeyPut -> KeysRevision
//   DELETE /v1/keys/{name}                         KeysRevision (a tombstone; the name leaves every assignment)
// Without If-Match a write lands whatever was there: the last write wins. W/"<revision>" is read as "<revision>".
// A PUT of a new agency, skill or key over SYNC_ACCOUNT_LIMITS answers 413 {error: "payload_too_large", limit, max}.
import { z } from 'zod';

/**
 * What one account may hold, by the name a 413 gives in `limit`. Tombstones count, because they are never removed.
 * They stop new names only: one the account already has can still be written, and deleting always works.
 */
export const SYNC_ACCOUNT_LIMITS = {
  agencies: 64,
  skills: 512,
  /** Files of all live skills together: an empty file costs nothing against the text limit. */
  skill_files: 4096,
  keys: 256,
} as const;

const Revision = z.number().int().nonnegative();
const Base64 = z.string().regex(/^[A-Za-z0-9+/_-]*={0,2}$/);

export const AgencyName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
/** The skill registry's rule (hyphen-separated runs of [a-z0-9]), at most 64 characters. */
export const SkillName = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
/** Never `.`, `..` (URL dot segments) or `vault` (the route PUT /v1/keys/vault): those are refused with 422 invalid_key. */
export const KeyName = z.string().regex(/^(?!(?:\.|\.\.|vault)$)[A-Za-z0-9_.-]{1,64}$/);

export const AgencySummary = z
  .object({ agency: AgencyName, revision: Revision, skills: z.number().int().nonnegative(), keys: z.array(KeyName) })
  .strict();
export type AgencySummary = z.infer<typeof AgencySummary>;

export const AgencyList = z
  .object({ schema: z.literal(1), revision: Revision, keysRevision: Revision, agencies: z.array(AgencySummary) })
  .strict();
export type AgencyList = z.infer<typeof AgencyList>;

export const AgencyPut = z.object({ schema: z.literal(1), agency: AgencyName }).strict();
export const AgencyKeysPut = z.object({ schema: z.literal(1), agency: AgencyName, keys: z.array(KeyName) }).strict();
export const AgencyRevision = z.object({ agency: AgencyName, revision: Revision }).strict();

export const SkillBaseline = z
  .object({ extension: z.string().min(1), source: z.string().regex(/^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{7,64}$/), path: z.string().min(1) })
  .strict();
export type SkillBaseline = z.infer<typeof SkillBaseline>;

/** One file of a skill folder: UTF-8 text. `content` only where the route says so. */
export const SkillFile = z
  .object({ path: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().nonnegative(), content: z.string().optional() })
  .strict();
export type SkillFile = z.infer<typeof SkillFile>;

export const Skill = z
  .object({
    agency: AgencyName,
    skill: SkillName,
    revision: Revision,
    kind: z.enum(['authored', 'override']),
    baseline: SkillBaseline.nullable(),
    deleted: z.boolean(),
    updated_at: z.iso.datetime(),
    updated_by_device: z.string().nullable(),
    files: z.array(SkillFile),
  })
  .strict();
export type Skill = z.infer<typeof Skill>;

export const SkillList = z.object({ schema: z.literal(1), agency: AgencyName, revision: Revision, skills: z.array(Skill) }).strict();
export type SkillList = z.infer<typeof SkillList>;

/** A push: the server computes each file's digest and size (given ones must agree) and ignores the revision. */
export const SkillPut = z
  .object({
    agency: AgencyName,
    skill: SkillName,
    revision: z.number().optional(),
    kind: z.enum(['authored', 'override']),
    baseline: SkillBaseline.nullable().optional(),
    deleted: z.literal(false).optional(),
    updated_at: z.string().optional(),
    updated_by_device: z.string().nullable().optional(),
    files: z.array(z.object({ path: z.string(), content: z.string(), sha256: z.string().optional(), bytes: z.number().optional() }).strict()).min(1),
  })
  .strict();

/** A wrap of the account data key: `passphrase` (scrypt + AES-256-GCM). `server` is reserved; other kinds are kept as sent. */
export const PassphraseWrap = z
  .object({
    kind: z.literal('passphrase'),
    kdf: z.object({ name: z.literal('scrypt'), N: z.number().int().positive(), r: z.number().int().positive(), p: z.number().int().positive(), salt: Base64 }).strict(),
    alg: z.literal('A256GCM'),
    iv: Base64,
    ct: Base64,
  })
  .strict();
export const VaultWrap = z.union([PassphraseWrap, z.looseObject({ kind: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/) })]);
export const Vault = z.object({ schema: z.literal(1), wraps: z.array(VaultWrap).min(1).max(8) }).strict();
export type Vault = z.infer<typeof Vault>;

/** One key's value, encrypted with the account data key (AES-256-GCM, AAD = the key name). A tombstone has empty iv and ct. */
export const KeyRecord = z
  .object({ name: KeyName, revision: Revision, alg: z.literal('A256GCM'), iv: Base64, ct: Base64, deleted: z.boolean(), updated_at: z.iso.datetime() })
  .strict();
export type KeyRecord = z.infer<typeof KeyRecord>;

export const KeyPut = z
  .object({ name: KeyName, alg: z.literal('A256GCM'), iv: Base64, ct: Base64, revision: z.number().optional(), deleted: z.literal(false).optional(), updated_at: z.string().optional() })
  .strict();

export const KeyList = z.object({ schema: z.literal(1), revision: Revision, vault: Vault.nullable(), keys: z.array(KeyRecord) }).strict();
export type KeyList = z.infer<typeof KeyList>;

export const KeysRevision = z.object({ revision: Revision }).strict();
