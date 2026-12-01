// Environment parsing for the CLI / Docker image, and the .env.example placeholders.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { configFromEnv, ConfigError } from '../src/config.ts';

const SECRET = 'a'.repeat(40); // test-only filler, not a secret
const mock = { CA_AUTH_SECRET: SECRET, CA_MOCK_GOOGLE_ISSUER: 'http://127.0.0.1:4810', CA_MOCK_GITHUB_URL: 'http://127.0.0.1:4811' };

describe('configFromEnv', () => {
  it('defaults to node:sqlite, database blobs, loopback, mock providers', () => {
    const c = configFromEnv(mock);
    expect(c.database).toEqual({ kind: 'sqlite', path: './data/accounts.sqlite' });
    expect(c.blobs).toEqual({ kind: 'db' });
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(4800);
    expect(c.providers.mode).toBe('mock');
    expect(c.services).toEqual([]);
  });

  it('selects Postgres by URL, filesystem blobs and per-service webhooks', () => {
    const c = configFromEnv({
      ...mock,
      CA_DATABASE_URL: 'postgres://accounts:placeholder@example.invalid:5432/accounts',
      CA_BLOBS: 'fs',
      CA_BLOB_DIR: '/var/lib/cordis-accounts/blobs',
      CA_DELETION_WEBHOOK_URLS: 'sync=http://127.0.0.1:9/a, premium-x=http://127.0.0.1:9/b',
      CA_DELETION_WEBHOOK_SECRET_SYNC: 'b'.repeat(16),
      CA_DELETION_WEBHOOK_SECRET_PREMIUM_X: 'c'.repeat(16),
    });
    expect(c.database.kind).toBe('postgres');
    expect(c.blobs).toEqual({ kind: 'fs', dir: '/var/lib/cordis-accounts/blobs' });
    expect(c.services?.map((t) => t.name)).toEqual(['sync', 'premium-x']);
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
    expect(() => configFromEnv({ ...mock, CA_DATABASE: 'mysql' })).toThrow(ConfigError);
  });

  it('.env.example uses placeholders and the standalone CLI requires an explicit database URL', () => {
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
    // Compose supplies its computed URL through environment:, overriding env_file.
    // The standalone CLI instead requires the documented optional full URL.
    expect(env.CA_DATABASE_URL).toBeUndefined();
    expect(() => configFromEnv(filled)).toThrow(/CA_DATABASE_URL/);
    expect(configFromEnv({
      ...filled, CA_DATABASE_URL: 'postgres://accounts:placeholder@127.0.0.1:5432/accounts',
    }).database.kind).toBe('postgres');
  });
});
