// A self-contained, loopback-only mock stack. Runtime files stay in an explicit disposable tree.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { startMocks } from '@cordis-accounts/mock-providers';
import { configFromEnv } from './config.ts';
import { startServer } from './server.ts';

if ((process.env.CA_PROVIDERS ?? 'mock') !== 'mock') throw new Error('dev supports CA_PROVIDERS=mock only');
const root = resolve(process.env.CA_RUN_DIR ?? '../../.work/self-hosted');
await mkdir(root, { recursive: true, mode: 0o700 });
const secretFile = resolve(root, 'mock-auth-secret');
if (!process.env.CA_AUTH_SECRET) {
  try { await writeFile(secretFile, randomBytes(48).toString('base64url'), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
}
const authSecret = process.env.CA_AUTH_SECRET || (await readFile(secretFile, 'utf8')).trim();
const mocks = await startMocks({
  googlePort: Number(process.env.CA_MOCK_GOOGLE_PORT ?? 0),
  githubPort: Number(process.env.CA_MOCK_GITHUB_PORT ?? 0),
});
let running;
try {
  running = await startServer(configFromEnv({
    ...process.env,
    CA_PROVIDERS: 'mock',
    CA_HOST: '127.0.0.1',
    CA_AUTH_SECRET: authSecret,
    CA_SQLITE_PATH: process.env.CA_SQLITE_PATH ?? resolve(root, 'accounts.sqlite'),
    CA_PGLITE_DIR: process.env.CA_PGLITE_DIR ?? resolve(root, 'pglite'),
    CA_MOCK_GOOGLE_ISSUER: mocks.google.issuer,
    CA_MOCK_GITHUB_URL: mocks.github.url,
  }));
} catch (error) {
  await mocks.stop();
  throw error;
}
console.log(JSON.stringify({ variant: 'self-hosted', mode: 'mock', url: running.url, database: running.service.db.kind,
  google: mocks.google.issuer, github: mocks.github.url }));
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  if (stopping) return;
  stopping = true;
  void running.close().then(() => mocks.stop()).catch((error) => { console.error(error); process.exitCode = 1; });
});
