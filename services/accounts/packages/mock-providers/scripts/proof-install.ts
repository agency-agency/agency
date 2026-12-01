// VM-only proof (not in CI): a real `pnpm add` resolves, downloads and integrity-checks a package from the mock registry.
// Usage: node scripts/proof-install.ts   (writes only under the OS temp dir; registry binds 127.0.0.1)
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { startMockRegistry } from '../src/index.ts';

const run = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), 'ca-registry-install-'));
const pkgDir = join(root, 'pkg');
const appDir = join(root, 'app');
await mkdir(pkgDir);
await mkdir(appDir);
await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: '@cordis-accounts/plugin-tiny-test', version: '0.0.7', type: 'module', main: 'index.js' }));
await writeFile(join(pkgDir, 'index.js'), 'export const hello = () => "hi from the mock registry";\n');
await writeFile(join(appDir, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }));
const reg = await startMockRegistry({ packages: [{ dir: pkgDir }] });
let code = 0;
try {
  const args = ['add', '@cordis-accounts/plugin-tiny-test@0.0.7', `--registry=${reg.url}/`, `--store-dir=${join(root, 'store')}`, '--config.cache-dir=' + join(root, 'cache')];
  const r = await run('pnpm', args, { cwd: appDir });
  console.log(r.stdout.trim().split('\n').slice(-3).join('\n'));
  const lock = await readFile(join(appDir, 'pnpm-lock.yaml'), 'utf8');
  const integrity = /integrity: (sha512-[^\s}]+)/.exec(lock)?.[1];
  console.log('lockfile integrity matches registry:', integrity === reg.packages[0]!.integrity);
  const mod = (await import(join(appDir, 'node_modules/@cordis-accounts/plugin-tiny-test/index.js'))) as { hello(): string };
  console.log('import ok:', mod.hello());
  if (integrity !== reg.packages[0]!.integrity) code = 1;
} catch (err) {
  console.error(err);
  code = 1;
} finally {
  await reg.stop();
  await rm(root, { recursive: true, force: true });
}
process.exit(code);
