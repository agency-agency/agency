// Environment parsing for the CLI, and the .env.example placeholders.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { configFromEnv, ConfigError } from '../src/config.ts';

const SECRET = 'a'.repeat(40); // test-only filler, not a secret
const mock = { CA_AUTH_SECRET: SECRET, CA_MOCK_GOOGLE_ISSUER: 'http://127.0.0.1:4810', CA_MOCK_GITHUB_URL: 'http://127.0.0.1:4811' };

describe('configFromEnv', () => {
  it('defaults to node:sqlite, loopback, mock providers', () => {
    const c = configFromEnv(mock);
    expect(c.database).toEqual({ path: './data/accounts.sqlite' });
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(4800);
    expect(c.providers.mode).toBe('mock');
  });

  it('takes the SQLite path from CA_SQLITE_PATH and ignores any other database setting', () => {
    const c = configFromEnv({ ...mock, CA_SQLITE_PATH: '/var/lib/cordis-accounts/accounts.sqlite', CA_DATABASE: 'postgres', CA_DATABASE_URL: 'postgres://accounts:placeholder@example.invalid:5432/accounts' });
    expect(c.database).toEqual({ path: '/var/lib/cordis-accounts/accounts.sqlite' });
  });

  it('refuses a missing or short secret and names keys, never values', () => {
    expect(() => configFromEnv({ ...mock, CA_AUTH_SECRET: 'short' })).toThrow(ConfigError);
    try {
      configFromEnv({ ...mock, CA_AUTH_SECRET: 'short-value-xyz' });
    } catch (e) {
      expect(String(e)).toContain('CA_AUTH_SECRET');
      expect(String(e)).not.toContain('short-value-xyz');
    }
    expect(() => configFromEnv({ CA_AUTH_SECRET: SECRET, CA_PROVIDERS: 'live' })).toThrow(/CA_GITHUB_CLIENT_ID/);
  });

  it('.env.example uses placeholders and starts the mock service as written', () => {
    const text = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
    const env: Record<string, string> = {};
    for (const line of text.split('\n')) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m) env[m[1]] = m[2];
    }
    expect(env.CA_AUTH_SECRET).toMatch(/^change-me/);
    expect(env.CA_HOST).toBe('127.0.0.1');
    for (const [k, v] of Object.entries(env)) if (/SECRET|PASSWORD/.test(k)) expect(v, k).toMatch(/^(change-me|$)/);
    const filled = { ...env, CA_AUTH_SECRET: SECRET };
    expect(configFromEnv(filled).database).toEqual({ path: './data/accounts.sqlite' });
    expect(env.CA_DATABASE).toBeUndefined();
    expect(env.CA_DATABASE_URL).toBeUndefined();
  });
});
