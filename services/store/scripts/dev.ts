// Donor: services/accounts/packages/variant-cloudflare/scripts/dev.ts (this repository, at d531ba1): wrangler dev --local
// on 127.0.0.1, the secret in a 0600 file under .work/ (never in argv or the output), port 0 for a free loopback port,
// and one JSON line on standard output once `GET /v1/health` answers; wrangler's own output goes to standard error.
// Changed: no providers, no migrations; the configuration is wrangler.toml where it is (its `[alias]` paths are relative
// to it), and the secret is handed over with --env-file. Wrangler's start-up npm version check (its banner) and
// miniflare's fetch of request.cf data are switched off, so the local Worker asks nothing of the network.
//
//   PORT                  the loopback port; 0, the default, takes a free one.
//   STORE_STATE_DIR       where the local KV is kept (relative paths resolve from this package); default .work/store-<port>.
//   STORE_PUBLISH_SECRET  the secret a PUT must carry, at least 32 characters. Without it every PUT answers 503.
// Arguments go to `wrangler dev`. Stop with Ctrl-C or SIGTERM.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = resolve(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin/wrangler.js');

/** A loopback port no one listens on now. */
function freePort(): Promise<number> {
  return new Promise((accept, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => accept(free));
    });
  });
}

const asked = Number(process.env.PORT ?? 0);
if (!Number.isInteger(asked) || asked < 0 || asked > 65535) throw new Error('PORT must be an integer from 0 to 65535');
const port = asked === 0 ? await freePort() : asked;
const state = resolve(pkg, process.env.STORE_STATE_DIR ?? `.work/store-${port}`);
await mkdir(state, { recursive: true });
const secret = process.env.STORE_PUBLISH_SECRET;
if (secret !== undefined && secret.length < 32) throw new Error('STORE_PUBLISH_SECRET must contain at least 32 characters');
const envFile = resolve(state, 'secrets.env');
await rm(envFile, { force: true });
await writeFile(envFile, secret === undefined ? '' : `STORE_PUBLISH_SECRET=${JSON.stringify(secret)}\n`, { mode: 0o600 });

const childEnv: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', CLOUDFLARE_CF_FETCH_ENABLED: 'false' };
for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CF_API_TOKEN', 'CF_ACCOUNT_ID', 'STORE_PUBLISH_SECRET']) delete childEnv[key];

let worker: ChildProcess | undefined;
function stop() {
  worker?.kill('SIGTERM');
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

/** Resolves once the Worker answers its health check; rejects if wrangler ends first. */
async function ready(base: string, ended: Promise<number>): Promise<void> {
  let over = false;
  void ended.then(() => {
    over = true;
  });
  while (!over) {
    const res = await fetch(`${base}/v1/health`).catch(() => null);
    if (res?.ok) return;
    await new Promise((wait) => setTimeout(wait, 100));
  }
  throw new Error('wrangler dev ended before the Worker answered');
}

const url = `http://127.0.0.1:${port}`;
const inspector = await freePort();
const dev = new Promise<number>((accept, reject) => {
  worker = spawn(
    process.execPath,
    [wrangler, 'dev', '--local', '--config', resolve(pkg, 'wrangler.toml'), '--persist-to', resolve(state, 'bindings'), '--env-file', envFile,
      '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspector), '--show-interactive-dev-session=false', ...process.argv.slice(2)],
    { cwd: pkg, env: childEnv, stdio: ['ignore', 2, 2] },
  );
  worker.once('error', reject);
  worker.once('exit', (code) => accept(code ?? 1));
});
try {
  await ready(url, dev);
  console.log(JSON.stringify({ url, state, publish: secret === undefined ? 'refused: no STORE_PUBLISH_SECRET' : 'ready' }));
  process.exitCode = await dev;
} finally {
  stop();
}
