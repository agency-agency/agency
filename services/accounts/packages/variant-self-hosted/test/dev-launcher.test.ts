import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

async function launch(database: 'sqlite' | 'pglite', root: string) {
  const child = spawn(process.execPath, ['src/dev.ts'], {
    cwd: packageRoot,
    env: { ...process.env, CA_DATABASE: database, CA_RUN_DIR: root, CA_PORT: '0', CA_PROVIDERS: 'mock', CA_AUTH_SECRET: '' },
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
    expect(ready.database).toBe(database);
    expect(ready.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${ready.url}/v1/health`)).json()).toMatchObject({ ok: true, mode: 'mock' });
    const jwks = await (await fetch(`${ready.url}/v1/services/jwks.json`)).json() as { keys: Array<{ kid: string; d?: string }> };
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0].d).toBeUndefined();
    expect((await stat(join(root, 'mock-auth-secret'))).mode & 0o777).toBe(0o600);
    if (database === 'sqlite') expect((await stat(join(root, 'accounts.sqlite'))).mode & 0o777).toBe(0o600);
    return jwks.keys[0].kid;
  } finally {
    child.kill('SIGTERM');
    const code = await exit;
    expect(code, stderr).toBe(0);
  }
}

for (const database of ['sqlite', 'pglite'] as const) it(`one-command ${database} mock stack restarts with the same signing key`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ca-launch-'));
  try { expect(await launch(database, root)).toBe(await launch(database, root)); }
  finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
