-- Agencies, skills and API keys an account syncs between its servers (packages/domain/src/sync.ts, SYNC_SCHEMA_SQL:
-- a test keeps the two the same). Every primary key starts with the account id. account_sync holds the account's
-- counters: `revision` counts agency and skill writes, `keys_revision` key and vault writes, and `write_token` names the
-- batch that wrote last, so every statement of a write's batch lands or none does. Key values are ciphertext only.

CREATE TABLE account_sync (
  account_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL,
  keys_revision INTEGER NOT NULL,
  write_token TEXT
);

CREATE TABLE account_agencies (
  account_id TEXT NOT NULL,
  agency TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, agency)
);

CREATE TABLE account_skills (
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
);

CREATE TABLE account_skill_files (
  account_id TEXT NOT NULL,
  agency TEXT NOT NULL,
  skill TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (account_id, agency, skill, path)
);

CREATE TABLE account_key_vault (
  account_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE account_keys (
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  alg TEXT NOT NULL,
  iv TEXT NOT NULL,
  ct TEXT NOT NULL,
  deleted INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, name)
);

CREATE TABLE account_agency_keys (
  account_id TEXT NOT NULL,
  agency TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (account_id, agency, name)
);
