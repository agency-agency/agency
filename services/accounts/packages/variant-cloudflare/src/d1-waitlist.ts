// WaitlistStore over D1. Table ca_waitlist from migrations/0004_waitlist.sql:
//   email TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL
// add() must be one statement (INSERT ... ON CONFLICT(email) DO NOTHING) so concurrent joins of the
// same address cannot both report 'added'; it reports 'added' when exactly one row changed.
import type { D1Database } from '@cloudflare/workers-types';
import type { WaitlistEntry, WaitlistStore } from '@cordis-accounts/domain';

export class D1WaitlistStore implements WaitlistStore {
  readonly #db: D1Database;
  constructor(db: D1Database) {
    this.#db = db;
  }
  async add(entry: WaitlistEntry): Promise<'added' | 'exists'> {
    const result = await this.#db
      .prepare('INSERT INTO ca_waitlist (email, created_at) VALUES (?, ?) ON CONFLICT(email) DO NOTHING')
      .bind(entry.email, entry.createdAt)
      .run();
    return result.meta.changes === 1 ? 'added' : 'exists';
  }
}
