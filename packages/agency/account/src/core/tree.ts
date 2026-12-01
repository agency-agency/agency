// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/tree.ts.
// Changed: none; the file is as written.
// In-memory accounts-tree/0 trees: read from a directory or decoded from a snapshot.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Issue } from './issues.ts';
import { safePath } from './issues.ts';
import { looksSecret } from './lint.ts';

export const MANIFEST_FILE = 'manifest.json';
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_TREE_BYTES = 8 * 1024 * 1024;

/** A tree held in memory. `manifest` is unparsed data until `validateTree` accepts it. */
export interface Tree {
  manifest: unknown;
  /** Tree-relative path (POSIX separators) -> stored bytes. Excludes the manifest. */
  files: Map<string, Uint8Array>;
}

export type TreeResult = { ok: true; tree: Tree } | { ok: false; issues: Issue[] };

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** Decodes a snapshot's `{manifest, files}` (base64 values) into a Tree. Strict base64 only. */
export function treeFromSnapshot(snapshot: { manifest: unknown; files: unknown }): TreeResult {
  const files = new Map<string, Uint8Array>();
  if (typeof snapshot.files !== 'object' || snapshot.files === null || Array.isArray(snapshot.files)) {
    return { ok: false, issues: [{ rule: 'files.base64', path: 'files' }] };
  }
  const issues: Issue[] = [];
  let total = 0;
  let i = 0;
  for (const [p, v] of Object.entries(snapshot.files as Record<string, unknown>)) {
    const ref = safePath(p, `files[${i}]`, looksSecret);
    i++;
    if (typeof v !== 'string' || !BASE64.test(v)) {
      issues.push({ rule: 'files.base64', path: ref });
      continue;
    }
    const bytes = new Uint8Array(Buffer.from(v, 'base64'));
    total += bytes.byteLength;
    if (bytes.byteLength > MAX_FILE_BYTES) issues.push({ rule: 'tree.too-large', path: ref });
    files.set(p, bytes);
  }
  if (total > MAX_TREE_BYTES) issues.push({ rule: 'tree.too-large' });
  if (issues.length) return { ok: false, issues };
  return { ok: true, tree: { manifest: snapshot.manifest, files } };
}

/** Encodes a Tree's files as the snapshot `files` record (sorted keys). */
export function filesToBase64(files: Map<string, Uint8Array>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of [...files.keys()].sort()) out[k] = encodeBase64(files.get(k)!);
  return out;
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Reads a tree directory: `manifest.json` plus every other regular file. Symlinks are refused
 * (`path.symlink-escape` when they point outside the tree, else `path.symlink`). Reads only `dir`.
 */
export async function readTreeDir(dir: string): Promise<TreeResult> {
  const root = await fs.promises.realpath(dir);
  const files = new Map<string, Uint8Array>();
  const issues: Issue[] = [];
  let manifest: unknown = undefined;
  let total = 0;
  let n = 0;
  async function walk(abs: string, rel: string): Promise<void> {
    const entries = await fs.promises.readdir(abs, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const childAbs = path.join(abs, e.name);
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      const ref = safePath(childRel, `entry[${n++}]`, looksSecret);
      if (e.isSymbolicLink()) {
        let escapes = true;
        try {
          const target = await fs.promises.realpath(childAbs);
          escapes = !isInside(root, target);
        } catch {
          // A dangling link resolves nowhere; treat it as escaping.
        }
        issues.push({ rule: escapes ? 'path.symlink-escape' : 'path.symlink', path: ref });
      } else if (e.isDirectory()) {
        await walk(childAbs, childRel);
      } else if (e.isFile()) {
        const st = await fs.promises.stat(childAbs);
        if (st.size > MAX_FILE_BYTES) {
          issues.push({ rule: 'tree.too-large', path: ref });
          continue;
        }
        const bytes = new Uint8Array(await fs.promises.readFile(childAbs));
        total += bytes.byteLength;
        if (childRel === MANIFEST_FILE) {
          try {
            manifest = JSON.parse(Buffer.from(bytes).toString('utf8'));
          } catch {
            issues.push({ rule: 'manifest.invalid', path: MANIFEST_FILE });
          }
        } else {
          files.set(childRel, bytes);
        }
      } else {
        issues.push({ rule: 'path.invalid', path: ref });
      }
    }
  }
  await walk(root, '');
  if (total > MAX_TREE_BYTES) issues.push({ rule: 'tree.too-large' });
  if (manifest === undefined && !issues.some((i) => i.path === MANIFEST_FILE)) {
    issues.push({ rule: 'manifest.missing', path: MANIFEST_FILE });
  }
  if (issues.length) return { ok: false, issues };
  return { ok: true, tree: { manifest, files } };
}

/** Writes a validated tree into `dir` (which must not exist yet). */
export async function writeTreeDir(dir: string, tree: Tree): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: false });
  await fs.promises.writeFile(path.join(dir, MANIFEST_FILE), JSON.stringify(tree.manifest, null, 2) + '\n');
  for (const [rel, bytes] of tree.files) {
    const abs = path.join(dir, ...rel.split('/'));
    if (!isInside(dir, abs)) throw new Error('refusing to write outside the tree');
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.writeFile(abs, bytes, { flag: 'wx' });
  }
}
