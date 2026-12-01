// Node-side checks: the committed Better Auth migration matches the frozen options, wrangler.toml
// carries placeholders only, and the Worker sources stay runtime-neutral.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { authSchemaSql } from '../../scripts/auth-schema.ts';

const pkg = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

describe('cloudflare variant config', () => {
  it('migrations/0001_better_auth.sql is what createAuthOptions needs (no drift)', async () => {
    expect(readFileSync(pkg('migrations/0001_better_auth.sql'), 'utf8')).toBe(await authSchemaSql());
  });

  it('wrangler.toml: placeholder ids only, no account, no workers.dev route, no secrets', () => {
    const toml = readFileSync(pkg('wrangler.toml'), 'utf8');
    expect(toml).toContain('database_id = "00000000-0000-0000-0000-000000000000"');
    const ids = [...toml.matchAll(/^\s*(\w*id)\s*=\s*"([^"]*)"/gm)].map((m) => [m[1], m[2]]);
    for (const [, v] of ids) expect(v).toMatch(/^[0-]+$/);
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
