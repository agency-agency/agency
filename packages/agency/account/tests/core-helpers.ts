// Donor: cordis-accounts@8072e55 (origin/main) packages/core/test/helpers.ts.
// Changed: the temp prefix is `ca-core-` (the donor's named its work packet).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll } from 'vitest';

const made: string[] = [];
afterAll(async () => {
  for (const d of made) await fs.promises.rm(d, { recursive: true, force: true });
});

/** A fresh directory under the OS temp dir, removed after the file's tests. */
export async function tmp(label = 'core'): Promise<string> {
  const d = await fs.promises.mkdtemp(path.join(os.tmpdir(), `ca-core-${label}-`));
  made.push(d);
  return d;
}

/** Digest of a directory: every entry's relative path, type, bytes or link target. */
export async function hashDir(dir: string): Promise<string> {
  const h = createHash('sha256');
  async function walk(abs: string, rel: string) {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(abs, { withFileTypes: true });
    } catch {
      h.update(`missing:${rel}\n`);
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const p = path.join(abs, e.name);
      const r = `${rel}/${e.name}`;
      if (e.isSymbolicLink()) h.update(`L:${r}->${await fs.promises.readlink(p)}\n`);
      else if (e.isDirectory()) {
        h.update(`D:${r}\n`);
        await walk(p, r);
      } else h.update(`F:${r}:${createHash('sha256').update(await fs.promises.readFile(p)).digest('hex')}\n`);
    }
  }
  await walk(dir, '');
  return h.digest('hex');
}
