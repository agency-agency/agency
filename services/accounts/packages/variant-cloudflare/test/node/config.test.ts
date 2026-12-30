// Node-side checks: the committed Better Auth migration matches the frozen options, wrangler.toml
// carries placeholders only, and the Worker sources stay runtime-neutral.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SYNC_SCHEMA_SQL, SYNC_TABLES } from '@cordis-accounts/domain';
import { authSchemaSql, generatedPart } from '../../scripts/auth-schema.ts';

const pkg = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

describe('cloudflare variant config', () => {
  it('migrations/0001_initial.sql starts with what createAuthOptions needs (no drift)', async () => {
    expect(generatedPart(readFileSync(pkg('migrations/0001_initial.sql'), 'utf8'))).toBe(await authSchemaSql());
  });

  it('migrations/0002_account_sync.sql creates the sync tables, as the domain declares them (no drift)', () => {
    const file = readFileSync(pkg('migrations/0002_account_sync.sql'), 'utf8').replace(/^--.*\n/gm, '');
    const statements = file.split(';').map((x) => x.trim()).filter(Boolean);
    expect(statements).toEqual(SYNC_SCHEMA_SQL.map((x) => x.trim()));
    expect(statements.map((x) => /^CREATE TABLE (\w+)/.exec(x)?.[1]).sort()).toEqual([...SYNC_TABLES].sort());
  });

  it('the first migration creates exactly the ca_* tables the Worker uses', () => {
    expect(readdirSync(pkg('migrations'))).toEqual(['0001_initial.sql', '0002_account_sync.sql']);
    const created = [...readFileSync(pkg('migrations/0001_initial.sql'), 'utf8').matchAll(/^create table "?(\w+)"?/gim)].map((m) => m[1]).sort();
    const dir = pkg('src');
    const used = new Set<string>();
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts'))) for (const m of readFileSync(`${dir}/${f}`, 'utf8').matchAll(/\bca_[a-z_]+\b/g)) used.add(m[0]);
    expect(created).toEqual(['account', 'deviceCode', 'session', 'user', 'verification', ...[...used].sort()].sort());
    expect([...used].sort()).toEqual(['ca_accounts', 'ca_devices', 'ca_events', 'ca_links', 'ca_plugin_lists', 'ca_revoked_tokens', 'ca_sessions']);
  });

  it('wrangler.toml: placeholder ids only, no account, no workers.dev route, no secrets', () => {
    const toml = readFileSync(pkg('wrangler.toml'), 'utf8');
    expect(toml).toContain('database_id = "00000000-0000-0000-0000-000000000000"');
    const ids = [...toml.matchAll(/^\s*(\w*id)\s*=\s*"([^"]*)"/gm)].map((m) => [m[1], m[2]]);
    // The rate-limit namespace is a number this account picks, not a Cloudflare resource id: the live one.
    for (const [k, v] of ids) expect(v).toMatch(k === 'namespace_id' ? /^1001$/ : /^[0-]+$/);
    expect(toml).toMatch(/^\[\[ratelimits\]\]\nname = "RATE_LIMIT"\nnamespace_id = "1001"\nsimple = \{ limit = 20, period = 60 \}$/m);
    expect(toml).not.toMatch(/^\s*account_id\s*=/m);
    expect(toml).not.toMatch(/^\s*(routes?|route)\s*=/m);
    expect(toml).toMatch(/^workers_dev = false$/m);
    expect(toml).not.toMatch(/CA_AUTH_SECRET\s*=/);
    expect(toml).not.toMatch(/CLIENT_SECRET\s*=/);
    // local vars point at loopback only
    for (const m of toml.matchAll(/"(https?:\/\/[^"]+)"/g)) expect(new URL(m[1]).hostname).toBe('127.0.0.1');
  });

  it('src has no node: imports and no process. (Workers runtime, Web APIs only)', () => {
    const dir = pkg('src');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
      const s = readFileSync(`${dir}/${f}`, 'utf8');
      expect(s, f).not.toMatch(/from ['"]node:/);
      expect(s, f).not.toMatch(/\bprocess\./);
    }
  });
});
