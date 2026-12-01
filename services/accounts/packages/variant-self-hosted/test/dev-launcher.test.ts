import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

async function launch(root: string) {
  const child = spawn(process.execPath, ['src/dev.ts'], {
    cwd: packageRoot,
    env: { ...process.env, CA_RUN_DIR: root, CA_PORT: '0', CA_PROVIDERS: 'mock', CA_AUTH_SECRET: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (data) => { stderr += String(data); });
  const exit = new Promise<number | null>((resolve) => child.once('exit', resolve));
  try {
    const ready = await new Promise<{ url: string; database: string }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`mock launcher readiness timeout: ${stderr}`)), 20_000);
      child.once('error', reject);
      child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`mock launcher exited ${code}: ${stderr}`)); });
      child.stdout.on('data', (data) => {
        stdout += String(data);
        const row = stdout.split('\n').find((line) => line.startsWith('{'));
        if (row) { clearTimeout(timeout); resolve(JSON.parse(row)); }
      });
    });
    expect(ready.database).toBe('sqlite');
    expect(ready.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${ready.url}/v1/health`)).json()).toMatchObject({ ok: true, mode: 'mock' });
    expect((await stat(join(root, 'mock-auth-secret'))).mode & 0o777).toBe(0o600);
    expect((await stat(join(root, 'accounts.sqlite'))).mode & 0o777).toBe(0o600);
    expect((await fetch(`${ready.url}/v1/services/jwks.json`)).status).toBe(404);
    return (await readFile(join(root, 'mock-auth-secret'), 'utf8')).trim();
  } finally {
    child.kill('SIGTERM');
    const code = await exit;
    expect(code, stderr).toBe(0);
  }
}

it('one-command SQLite mock stack restarts with the same auth secret and database', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ca-launch-'));
  try { expect(await launch(root)).toBe(await launch(root)); }
  finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
