// A single, local-only mock entry point. Wrangler secrets stay in a 0600 .dev.vars under .work/;
// the secret survives restarts with the local D1 state, and never appears in argv or startup logs.
// Port 0 takes a free loopback port. Once the Worker answers /v1/health, one JSON line on standard output
// says where it listens (as the self-hosted variant's dev launcher does); wrangler's own output goes to
// standard error.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { startMocks, type Mocks } from '@cordis-accounts/mock-providers';

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = resolve(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin/wrangler.js');
const mode = process.env.CA_PROVIDERS ?? process.env.CA_MODE ?? 'mock';
if (mode !== 'mock') throw new Error('This local launcher supports mock providers only. Live mode remains unexecuted.');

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

const asked = Number(process.env.PORT ?? process.env.CA_PORT ?? 8787);
if (!Number.isInteger(asked) || asked < 0 || asked > 65535) throw new Error('PORT must be an integer from 0 to 65535');
const port = asked === 0 ? await freePort() : asked;
const state = resolve(pkg, process.env.CA_STATE_DIR ?? `../../.work/cloudflare-${port}`);
const runtime = resolve(state, 'runtime');
await mkdir(runtime, { recursive: true });
const config = resolve(runtime, 'wrangler.toml');
const source = await readFile(resolve(pkg, 'wrangler.toml'), 'utf8');
await writeFile(config, source
  .replace('main = "src/dev-worker.ts"', `main = ${JSON.stringify(resolve(pkg, 'src/dev-worker.ts'))}`)
  .replace('migrations_dir = "migrations"', `migrations_dir = ${JSON.stringify(resolve(pkg, 'migrations'))}`));
const secrets = resolve(runtime, '.dev.vars');
let secret = process.env.CA_AUTH_SECRET;
if (!secret) {
  const previous = await readFile(secrets, 'utf8').catch(() => '');
  const found = /^CA_AUTH_SECRET=("[^"]*")$/m.exec(previous)?.[1];
  secret = found ? JSON.parse(found) as string : randomBytes(32).toString('base64url');
}
if (secret.length < 32) throw new Error('CA_AUTH_SECRET must contain at least 32 characters');

let mocks: Mocks | undefined;
let worker: ChildProcess | undefined;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  worker?.kill('SIGTERM');
  await mocks?.stop();
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
const childEnv = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CF_API_TOKEN', 'CF_ACCOUNT_ID']) delete childEnv[key];

function run(args: string[]): Promise<number> {
  return new Promise((accept, reject) => {
    worker = spawn(process.execPath, [wrangler, ...args], { cwd: pkg, env: childEnv, stdio: ['ignore', 2, 2] });
    worker.once('error', reject);
    worker.once('exit', (code) => accept(code ?? 1));
  });
}

/** Resolves once the Worker answers its health check; rejects if wrangler ends first. */
async function ready(base: string, ended: Promise<number>): Promise<void> {
  let over = false;
  void ended.then(() => { over = true; });
  while (!over) {
    const res = await fetch(`${base}/v1/health`).catch(() => null);
    if (res?.ok) return;
    await new Promise((wait) => setTimeout(wait, 100));
  }
  throw new Error('wrangler dev ended before the Worker answered');
}

try {
  const suppliedGoogle = process.env.MOCK_GOOGLE_ISSUER;
  const suppliedGithub = process.env.MOCK_GITHUB_URL;
  if (!!suppliedGoogle !== !!suppliedGithub) throw new Error('Set both MOCK_GOOGLE_ISSUER and MOCK_GITHUB_URL, or neither');
  if (!suppliedGoogle) mocks = await startMocks({ host: '127.0.0.1', googlePort: Number(process.env.CA_MOCK_GOOGLE_PORT ?? 4810), githubPort: Number(process.env.CA_MOCK_GITHUB_PORT ?? 4811) });
  const vars: Record<string, string> = {
    CA_AUTH_SECRET: secret,
    CA_PROVIDERS: 'mock',
    CA_BASE_URL: `http://127.0.0.1:${port}`,
    MOCK_GOOGLE_ISSUER: suppliedGoogle ?? mocks!.google.issuer,
    MOCK_GITHUB_URL: suppliedGithub ?? mocks!.github.url,
  };
  if (process.env.CA_TRUSTED_ORIGINS !== undefined) vars.CA_TRUSTED_ORIGINS = process.env.CA_TRUSTED_ORIGINS;
  for (const url of [vars.MOCK_GOOGLE_ISSUER, vars.MOCK_GITHUB_URL]) if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) throw new Error('Local mock providers must use loopback URLs');
  await writeFile(secrets, Object.entries(vars).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600 });
  const local = ['--local', '--persist-to', resolve(state, 'bindings'), '--config', config];
  const migration = await run(['d1', 'migrations', 'apply', 'DB', ...local]);
  if (migration !== 0) throw new Error(`D1 local migration failed (${migration})`);
  const inspector = await freePort();
  const dev = run(['dev', ...local, '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspector), '--show-interactive-dev-session=false', ...process.argv.slice(2)]);
  await ready(vars.CA_BASE_URL, dev);
  console.log(JSON.stringify({ variant: 'cloudflare', mode: 'mock', url: vars.CA_BASE_URL, database: 'd1', state, google: vars.MOCK_GOOGLE_ISSUER, github: vars.MOCK_GITHUB_URL }));
  process.exitCode = await dev;
} finally {
  await stop();
}
