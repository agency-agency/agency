-- Retain only hashes of revoked auth tokens, so the domain can answer device_revoked precisely.
CREATE TABLE ca_revoked_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  revoked_at TEXT NOT NULL
);
