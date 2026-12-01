// WaitlistStore over the self-hosted Kysely database. Table ca_waitlist, created by
// migration 5 in src/schema.ts: email text primary key, created_at text not null. add() is one
// INSERT ... ON CONFLICT (email) DO NOTHING; it reports 'added' when exactly one row was inserted.
// Works on node:sqlite, PGlite and PostgreSQL alike.
import type { Kysely } from 'kysely';
import type { WaitlistEntry, WaitlistStore } from '@cordis-accounts/domain';
import type { Database } from './schema.ts';

export class KyselyWaitlistStore implements WaitlistStore {
  readonly #db: Kysely<Database>;
  constructor(db: Kysely<Database>) {
    this.#db = db;
  }
  async add(entry: WaitlistEntry): Promise<'added' | 'exists'> {
    const rows = await this.#db
      .insertInto('ca_waitlist')
      .values({ email: entry.email, created_at: entry.createdAt })
      .onConflict((oc) => oc.column('email').doNothing())
      .returning('email')
      .execute();
    return rows.length === 1 ? 'added' : 'exists';
  }
}
