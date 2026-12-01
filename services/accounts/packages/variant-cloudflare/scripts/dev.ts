// A single, local-only mock entry point. Wrangler secrets stay in a 0600 .dev.vars under .work/;
// the secret survives restarts with the local D1 state, and never appears in argv or startup logs.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { startMocks, type Mocks } from '@cordis-accounts/mock-providers';

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.env.CA_PROVIDERS ?? process.env.CA_MODE ?? 'mock';
if (mode !== 'mock') throw new Error('This local launcher supports mock providers only. Live mode remains unexecuted.');
const port = Number(process.env.PORT ?? process.env.CA_PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
const state = resolve(pkg, process.env.CA_STATE_DIR ?? `../../.work/cloudflare-${port}`);
const runtime = resolve(state, 'runtime');
await mkdir(runtime, { recursive: true });
const config = resolve(runtime, 'wrangler.toml');
const source = await readFile(resolve(pkg, 'wrangler.toml'), 'utf8');
await writeFile(config, source
  .replace('main = "src/worker.ts"', `main = ${JSON.stringify(resolve(pkg, 'src/worker.ts'))}`)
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
    worker = spawn('wrangler', args, { cwd: pkg, env: childEnv, stdio: 'inherit' });
    worker.once('error', reject);
    worker.once('exit', (code) => accept(code ?? 1));
  });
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
  for (const key of ['CA_SERVICES', 'CA_TRUSTED_ORIGINS', 'CA_SESSION_VERSION', 'CA_MIN_SESSION_VERSION', 'CA_SIGNIN_ALLOWLIST', 'CA_GOOGLE_SIGNIN']) if (process.env[key] !== undefined) vars[key] = process.env[key]!;
  for (const url of [vars.MOCK_GOOGLE_ISSUER, vars.MOCK_GITHUB_URL]) if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) throw new Error('Local mock providers must use loopback URLs');
  await writeFile(secrets, Object.entries(vars).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600 });
  const local = ['--local', '--persist-to', resolve(state, 'bindings'), '--config', config];
  const migration = await run(['d1', 'migrations', 'apply', 'DB', ...local]);
  if (migration !== 0) throw new Error(`D1 local migration failed (${migration})`);
  console.log(`cloudflare mock service: http://127.0.0.1:${port}; state: ${state}`);
  process.exitCode = await run(['dev', ...local, '--ip', '127.0.0.1', '--port', String(port), ...process.argv.slice(2)]);
} finally {
  await stop();
}
