import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FAIL_SCENARIOS, loadFixtureUsers, parseFail, startMocks } from '../src/index.ts';

describe('startMocks', () => {
  it('starts google, github and registry on 127.0.0.1 and stops cleanly', async () => {
    const m = await startMocks();
    try {
      for (const u of [m.google.issuer, m.github.url, m.registry.url]) expect(new URL(u).hostname).toBe('127.0.0.1');
      expect(m.google.clientId).toBe('mock-google');
      expect(m.github.clientId).toBe('mock-github');
      expect((await fetch(`${m.google.url}/.well-known/openid-configuration`)).status).toBe(200);
      expect((await fetch(`${m.registry.url}/-/ping`)).status).toBe(200);
      m.setFail({ github: 'email_null' });
      m.setAutoPick('github', 'ada');
      const r = await fetch(`${m.github.url}/login/oauth/authorize?client_id=mock-github&redirect_uri=http://127.0.0.1:9/cb`, { redirect: 'manual' });
      expect(r.status).toBe(302);
    } finally {
      await m.stop();
    }
    await expect(fetch(`${m.google.url}/jwks`)).rejects.toThrow();
  });

  it('users come from the contracts fixture: ada and bram, sharing one @example.invalid email', () => {
    const users = loadFixtureUsers();
    expect(users.map((u) => u.key)).toEqual(['ada', 'bram']);
    expect(new Set(users.map((u) => u.email)).size).toBe(1);
    for (const u of users) expect(u.email).toMatch(/@example\.invalid$/);
  });

  it('parseFail knows the scenarios and refuses others', () => {
    for (const s of FAIL_SCENARIOS) expect(parseFail(s)).toBe(s);
    expect(parseFail(undefined)).toBeNull();
    expect(() => parseFail('teapot')).toThrow(/unknown --fail/);
  });

  it('CLI prints the URLs as JSON and honours --fail', async () => {
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const child = spawn(process.execPath, [cli, '--fail', 'github:email_null'], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      const [chunk] = (await once(child.stdout, 'data')) as [Buffer];
      const info = JSON.parse(chunk.toString().split('\n')[0]!) as { google: { issuer: string }; github: { url: string }; fail: Record<string, string> };
      expect(new URL(info.google.issuer).hostname).toBe('127.0.0.1');
      expect(info.fail).toEqual({ github: 'email_null' });
    } finally {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
  }, 30_000);
});
