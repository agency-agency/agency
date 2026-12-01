// Snapshot blob stores: in the database (`ca_blob`) or on the filesystem under a root directory.
// Both keep bytes opaque. Keys come from the domain (`acct_…/snap_…`); the filesystem store still
// refuses any key that could leave its root.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve, sep } from 'node:path';
import type { Kysely } from 'kysely';
import type { BlobStore } from '@cordis-accounts/domain';
import type { Database } from './schema.ts';

export type BlobConfig = { kind: 'db' } | { kind: 'fs'; dir: string };

const copy = (v: Uint8Array): Uint8Array => {
  const out = new Uint8Array(v.byteLength);
  out.set(v);
  return out;
};

export class DbBlobStore implements BlobStore {
  readonly #db: Kysely<Database>;
  constructor(db: Kysely<Database>) {
    this.#db = db;
  }
  async put(key: string, bytes: Uint8Array): Promise<void> {
    const v = copy(bytes);
    await this.#db.insertInto('ca_blob').values({ key, bytes: v }).onConflict((oc) => oc.column('key').doUpdateSet({ bytes: v })).execute();
  }
  async get(key: string): Promise<Uint8Array | null> {
    const r = await this.#db.selectFrom('ca_blob').select('bytes').where('key', '=', key).executeTakeFirst();
    return r ? copy(r.bytes) : null;
  }
  async delete(key: string): Promise<void> {
    await this.#db.deleteFrom('ca_blob').where('key', '=', key).execute();
  }
}

const KEY = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

export class FsBlobStore implements BlobStore {
  readonly root: string;
  constructor(dir: string) {
    this.root = resolve(dir);
  }
  #path(key: string): string {
    if (!KEY.test(key)) throw new Error('blob key refused');
    const p = join(this.root, ...key.split('/')) + '.blob';
    if (!p.startsWith(this.root + sep)) throw new Error('blob key refused');
    return p;
  }
  async put(key: string, bytes: Uint8Array): Promise<void> {
    const p = this.#path(key);
    await mkdir(dirname(p), { recursive: true, mode: 0o700 });
    const tmp = `${p}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, p); // atomic replace: a reader sees the old or the new bytes, never half
  }
  async get(key: string): Promise<Uint8Array | null> {
    try {
      return copy(await readFile(this.#path(key)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
  async delete(key: string): Promise<void> {
    await rm(this.#path(key), { force: true });
  }
}

export function openBlobStore(config: BlobConfig, db: Kysely<Database>): BlobStore {
  return config.kind === 'fs' ? new FsBlobStore(config.dir) : new DbBlobStore(db);
}
