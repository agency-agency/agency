-- Google "join the waitlist" addresses. One row per lower-cased address, first arrival time kept.
CREATE TABLE ca_waitlist (
  email TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL
);
