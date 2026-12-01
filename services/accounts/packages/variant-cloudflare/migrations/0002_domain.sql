-- AccountStore tables for the cloudflare variant (D1). Each row keeps its indexed key columns plus
-- the full record as JSON in `data`, so optional contract fields round-trip exactly.
CREATE TABLE IF NOT EXISTS ca_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ca_links (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  data TEXT NOT NULL,
  UNIQUE (provider, subject)
);
CREATE INDEX IF NOT EXISTS ca_links_account ON ca_links (account_id);

CREATE TABLE IF NOT EXISTS ca_devices (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ca_devices_account ON ca_devices (account_id);
CREATE INDEX IF NOT EXISTS ca_devices_session ON ca_devices (session_id);

CREATE TABLE IF NOT EXISTS ca_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ca_sessions_account ON ca_sessions (account_id);

CREATE TABLE IF NOT EXISTS ca_snapshots (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ca_snapshots_account ON ca_snapshots (account_id, created_at);

CREATE TABLE IF NOT EXISTS ca_heads (
  account_id TEXT PRIMARY KEY NOT NULL,
  head TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ca_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ca_events_account ON ca_events (account_id);
