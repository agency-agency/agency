#!/usr/bin/env node
// Only this process's .work directory is removed.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
if (args.length > 0) throw new Error('Usage: test:postgres');
const workRoot = fileURLToPath(new URL('../../../.work/', import.meta.url));
await mkdir(workRoot, { recursive: true });
const root = await mkdtemp(join(workRoot, 'postgres-'));
const data = join(root, 'data');
const socket = join(root, 'socket');
await mkdir(socket, { mode: 0o700 });
const log = await open(join(root, 'server.log'), 'wx', 0o600);
let server;
let serverDone;
let tests;
let signal;
for (const name of ['SIGINT', 'SIGTERM']) {
  process.on(name, () => {
    signal = name;
    tests?.kill(name);
    server?.kill('SIGINT');
  });
}

function start(command, args, options = {}) {
  const child = spawn(command, args, { cwd: packageRoot, stdio: 'inherit', ...options });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, killedBy) => resolve({ code, signal: killedBy }));
  });
  // Attach immediately, including while readiness is being polled.
  done.catch(() => {});
  return { child, done };
}

async function stopServer() {
  if (!server) return;
  const child = server;
  let timer;
  try {
    if (child.exitCode === null && child.signalCode === null) {
      // PostgreSQL fast shutdown rolls back clients; smart shutdown can wait forever.
      child.kill('SIGINT');
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), 10_000); });
      if (await Promise.race([serverDone, timeout]) === 'timeout') {
        child.kill('SIGKILL');
        await serverDone;
        throw new Error('Disposable PostgreSQL exceeded 10s shutdown deadline; forced termination');
      }
    }
    const stopped = await serverDone;
    if (stopped.code !== 0) throw new Error(`PostgreSQL shutdown failed (${stopped.signal ?? stopped.code})`);
  } finally {
    clearTimeout(timer);
    server = undefined;
  }
}

let result = { status: 'failed' };
try {
  const init = start('initdb', ['-D', data, '-U', 'ca_test', '--auth-local=trust', '--auth-host=trust', '--encoding=UTF8', '--no-locale'], { stdio: ['ignore', log.fd, log.fd] });
  if ((await init.done).code !== 0) throw new Error(`initdb failed; inspect ${root}/server.log`);
  if (signal) throw new Error(`Interrupted by ${signal}`);
  const portProbe = createServer();
  await new Promise((resolve, reject) => {
    portProbe.once('error', reject);
    portProbe.listen(0, '127.0.0.1', resolve);
  });
  const port = portProbe.address().port;
  await new Promise((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));
  const postgres = start('postgres', ['-D', data, '-h', '127.0.0.1', '-p', String(port), '-k', socket, '-c', 'max_connections=80'], { stdio: ['ignore', log.fd, log.fd] });
  server = postgres.child;
  serverDone = postgres.done;
  let serverExit;
  postgres.done.then((value) => { serverExit = value; }, (error) => { serverExit = error; });
  const address = `postgresql://ca_test@127.0.0.1:${port}/postgres`;
  let version;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (serverExit || signal) throw new Error(`PostgreSQL stopped before readiness; inspect ${root}/server.log`);
    const client = new pg.Client({ connectionString: address, connectionTimeoutMillis: 500 });
    try {
      await client.connect();
      const identity = (await client.query("SELECT version() AS version, current_setting('data_directory') AS data_directory")).rows[0];
      if (identity.data_directory !== data) throw new Error('Port belongs to another PostgreSQL cluster');
      version = identity.version;
      break;
    } catch {
      await delay(100);
    } finally {
      await client.end();
    }
  }
  if (!version) throw new Error(`PostgreSQL readiness timed out; inspect ${root}/server.log`);
  console.log(`Disposable loopback PostgreSQL: ${version}\nEvidence: ${root}`);
  const run = start('pnpm', ['exec', 'vitest', 'run', 'test/store-conformance.test.ts', 'test/service-persistence.test.ts', 'test/http-parity.test.ts', 'test/postgres-concurrency.test.ts', '--reporter=verbose'], {
    cwd: packageRoot,
    env: { ...process.env, CA_TEST_POSTGRES_URL: address },
  });
  tests = run.child;
  const exit = await run.done;
  tests = undefined;
  if (exit.code !== 0) throw new Error(`PostgreSQL suites failed (${exit.signal ?? exit.code})`);
  if (serverExit || signal) throw new Error('PostgreSQL exited unexpectedly during its tests');
  result = { status: 'passed', version, port };
  await stopServer();
} catch (error) {
  result = { ...result, status: 'failed', error: error.message };
  console.error(error.message);
  process.exitCode = 1;
} finally {
  try {
    await stopServer();
  } catch (error) {
    result = { ...result, status: 'failed', error: error.message };
    console.error(error.message);
    process.exitCode = 1;
  }
  await log.close();
  await writeFile(join(root, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
  await rm(data, { recursive: true, force: true });
  await rm(socket, { recursive: true, force: true });
  console.log(`PostgreSQL stopped; cluster removed. Logs retained at ${root}`);
}
