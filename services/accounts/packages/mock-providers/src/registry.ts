import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { createAdaptorServer } from '@hono/node-server';
import { Hono } from 'hono';
import { assertLoopback, close, listen, urlFor } from './net.ts';

const run = promisify(execFile);

export type RegistryPackageInput = { dir: string } | { tarballPath: string };

export interface MockRegistryOptions {
  port?: number;
  host?: string;
  packages?: RegistryPackageInput[];
}

export interface RegistryEntry {
  name: string;
  version: string;
  /** `sha512-<base64>` (SRI), as npm and pnpm verify it. */
  integrity: string;
  /** hex sha1 of the tarball (legacy `dist.shasum`). */
  shasum: string;
  tarballUrl: string;
  size: number;
}

export interface MockRegistry {
  url: string;
  port: number;
  packages: RegistryEntry[];
  stop(): Promise<void>;
}

/** Read one file out of a gzipped ustar tarball (npm/pnpm pack output). */
export function readFileFromTgz(tgz: Buffer, wanted: string): Buffer | undefined {
  const tar = gunzipSync(tgz);
  let off = 0;
  let longName: string | undefined;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const field = (s: number, l: number) => header.subarray(s, s + l).toString('utf8').replace(/\0.*$/s, '');
    let name = field(0, 100);
    const prefix = field(345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(header[156] ?? 48);
    const dataStart = off + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    if (type === 'x' || type === 'g') continue;
    if (longName) {
      name = longName;
      longName = undefined;
    }
    if ((type === '0' || type === '\0') && name === wanted) return Buffer.from(data);
  }
  return undefined;
}

/** `pnpm pack` a package dir into a temp dir and return the tarball bytes (workspace: ranges are rewritten by pnpm). */
export async function packDir(dir: string): Promise<Buffer> {
  const dest = await mkdtemp(join(tmpdir(), 'ca-mock-registry-'));
  try {
    await run('pnpm', ['pack', '--pack-destination', dest], { cwd: dir, env: { ...process.env, npm_config_loglevel: 'error' } });
    const files = (await readdir(dest)).filter((f) => f.endsWith('.tgz'));
    if (files.length !== 1) throw new Error(`pnpm pack in ${dir} produced ${files.length} tarballs`);
    return await readFile(join(dest, files[0]!));
  } finally {
    await rm(dest, { recursive: true, force: true });
  }
}

interface Stored {
  entry: RegistryEntry;
  manifest: Record<string, unknown>;
  tarball: Buffer;
  fileName: string;
}

const tarballFileName = (name: string, version: string) => `${name.includes('/') ? name.split('/')[1] : name}-${version}.tgz`;

/**
 * Read-only npm registry: GET packument, GET tarball. Every package comes from `pnpm pack` of a dir (or a prebuilt
 * tarball); `dist.integrity` / `dist.shasum` are computed from the exact bytes served and `dist.tarball` points back here.
 */
export async function startMockRegistry(opts: MockRegistryOptions = {}): Promise<MockRegistry> {
  const host = opts.host ?? '127.0.0.1';
  assertLoopback(host);
  const tarballs: Buffer[] = [];
  for (const p of opts.packages ?? []) tarballs.push('dir' in p ? await packDir(p.dir) : await readFile(p.tarballPath));

  const byName = new Map<string, Map<string, Stored>>();
  let base = '';

  const app = new Hono();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  const notFound = () => json({ error: 'Not found' }, 404);

  app.on(['PUT', 'POST', 'DELETE', 'PATCH'], '*', () => json({ error: 'read-only mock registry' }, 405));
  app.get('/-/ping', () => json({}));

  app.get('*', (c) => {
    // Paths: /<name>, /@scope%2fname, /@scope/name, /<name>/-/<file>.tgz, /@scope/name/-/<file>.tgz
    const path = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, '');
    const tarIdx = path.indexOf('/-/');
    const name = tarIdx >= 0 ? path.slice(0, tarIdx) : path;
    const versions = byName.get(name);
    if (!versions) return notFound();
    if (tarIdx >= 0) {
      const file = path.slice(tarIdx + 3);
      for (const s of versions.values()) {
        if (s.fileName === file) {
          return new Response(new Uint8Array(s.tarball), {
            headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(s.tarball.length) },
          });
        }
      }
      return notFound();
    }
    const list = [...versions.values()];
    const latest = list[list.length - 1]!;
    const time: Record<string, string> = { created: '2026-11-04T00:00:00.000Z', modified: '2026-11-04T00:00:00.000Z' };
    for (const s of list) time[s.entry.version] = '2026-11-04T00:00:00.000Z';
    return json({
      _id: name,
      name,
      'dist-tags': { latest: latest.entry.version },
      versions: Object.fromEntries(list.map((s) => [s.entry.version, s.manifest])),
      time,
      modified: time.modified,
    });
  });

  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  const port = await listen(server, opts.port ?? 0, host);
  base = urlFor(host, port);

  const entries: RegistryEntry[] = [];
  for (const tgz of tarballs) {
    const pkgRaw = readFileFromTgz(tgz, 'package/package.json');
    if (!pkgRaw) throw new Error('tarball has no package/package.json');
    const pkg = JSON.parse(pkgRaw.toString('utf8')) as Record<string, unknown>;
    const name = String(pkg.name);
    const version = String(pkg.version);
    const fileName = tarballFileName(name, version);
    const entry: RegistryEntry = {
      name,
      version,
      integrity: `sha512-${createHash('sha512').update(tgz).digest('base64')}`,
      shasum: createHash('sha1').update(tgz).digest('hex'),
      tarballUrl: `${base}/${name}/-/${fileName}`,
      size: tgz.length,
    };
    const manifest = {
      ...pkg,
      _id: `${name}@${version}`,
      dist: { integrity: entry.integrity, shasum: entry.shasum, tarball: entry.tarballUrl },
    };
    if (!byName.has(name)) byName.set(name, new Map());
    byName.get(name)!.set(version, { entry, manifest, tarball: tgz, fileName });
    entries.push(entry);
  }

  return { url: base, port, packages: entries, stop: () => close(server) };
}
