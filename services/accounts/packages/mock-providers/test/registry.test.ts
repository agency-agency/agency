import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { packDir, readFileFromTgz, startMockRegistry, type MockRegistry } from '../src/index.ts';

let tmp: string;
let reg: MockRegistry;
const NAME = '@cordis-accounts/plugin-tiny-test';

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'ca-registry-reg-'));
  await writeFile(join(tmp, 'package.json'), JSON.stringify({ name: NAME, version: '0.0.7', type: 'module', main: 'index.js', files: ['index.js'] }));
  await writeFile(join(tmp, 'index.js'), 'export const hello = () => "hi";\n');
  reg = await startMockRegistry({ packages: [{ dir: tmp }] });
}, 60_000);
afterAll(async () => {
  await reg.stop();
  await rm(tmp, { recursive: true, force: true });
});

describe('mock npm registry (read-only)', () => {
  it('binds 127.0.0.1', () => {
    expect(new URL(reg.url).hostname).toBe('127.0.0.1');
  });

  it('serves a packument whose dist.integrity (sha512) and shasum match the tarball it serves', async () => {
    for (const path of [`/${NAME}`, `/${NAME.replace('/', '%2f')}`, `/${NAME.replace('/', '%2F')}`]) {
      const res = await fetch(`${reg.url}${path}`);
      expect(res.status).toBe(200);
      const doc = (await res.json()) as {
        name: string;
        'dist-tags': { latest: string };
        versions: Record<string, { name: string; version: string; dist: { tarball: string; integrity: string; shasum: string } }>;
      };
      expect(doc.name).toBe(NAME);
      expect(doc['dist-tags'].latest).toBe('0.0.7');
      const v = doc.versions['0.0.7']!;
      expect(v.name).toBe(NAME);
      expect(new URL(v.dist.tarball).origin).toBe(reg.url);
      const tgz = Buffer.from(await (await fetch(v.dist.tarball)).arrayBuffer());
      expect(`sha512-${createHash('sha512').update(tgz).digest('base64')}`).toBe(v.dist.integrity);
      expect(createHash('sha1').update(tgz).digest('hex')).toBe(v.dist.shasum);
      expect(readFileFromTgz(tgz, 'package/index.js')?.toString()).toContain('hello');
    }
  });

  it('accepts prebuilt tarballs too', async () => {
    const tgz = await packDir(tmp);
    const p = join(tmp, 'prebuilt.tgz');
    await writeFile(p, tgz);
    const r2 = await startMockRegistry({ packages: [{ tarballPath: p }] });
    try {
      expect(r2.packages[0]).toMatchObject({ name: NAME, version: '0.0.7', integrity: `sha512-${createHash('sha512').update(tgz).digest('base64')}` });
    } finally {
      await r2.stop();
    }
  }, 60_000);

  it('is read-only and 404s unknown packages', async () => {
    expect((await fetch(`${reg.url}/${NAME}`, { method: 'PUT', body: '{}' })).status).toBe(405);
    expect((await fetch(`${reg.url}/left-pad`)).status).toBe(404);
    expect((await fetch(`${reg.url}/${NAME}/-/nope-1.0.0.tgz`)).status).toBe(404);
  });

  it('refuses to bind a non-loopback host', async () => {
    await expect(startMockRegistry({ host: '0.0.0.0' })).rejects.toThrow(/loopback only/);
  });
});
