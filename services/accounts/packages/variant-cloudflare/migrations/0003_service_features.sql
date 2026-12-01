-- Durable brave/accounts-style features. Delivery rows and signing keys survive account deletion.
CREATE TABLE ca_key_slots (
  account_id TEXT NOT NULL,
  service TEXT NOT NULL,
  key_name TEXT NOT NULL,
  key_material TEXT NOT NULL,
  serial_number INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, service, key_name)
);

CREATE TABLE ca_webhook_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  service TEXT NOT NULL,
  account_id TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  next_attempt_at TEXT,
  data TEXT NOT NULL
);
CREATE INDEX ca_webhook_due ON ca_webhook_deliveries (state, next_attempt_at);

CREATE TABLE ca_signing_keys (
  kid TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE ca_active_signing_key (
  singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
  kid TEXT NOT NULL REFERENCES ca_signing_keys(kid)
);

-- Retain only hashes of revoked auth tokens, so the domain can answer device_revoked precisely.
CREATE TABLE ca_revoked_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  revoked_at TEXT NOT NULL
);
