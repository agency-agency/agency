// The live deployment description is committed, complete and still secret-free, and a
// deploy dry-run builds it without contacting Cloudflare. Nothing here deploys or registers anything.
//   wrangler.live.toml    the live Worker config (CA_PROVIDERS=live, https CA_BASE_URL, custom domain)
//   deploy/github-app.json the GitHub App manifest the operator registers
//   deploy/secrets.names  the secret binding names `wrangler secret put` must receive, one per line
//   scripts/deploy-dry-run.sh  `wrangler deploy --dry-run --config wrangler.live.toml`
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const pkg = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string) => readFileSync(pkg(p), 'utf8');
const varOf = (toml: string, name: string) => new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, 'm').exec(toml)?.[1];

describe('wrangler.live.toml', () => {
  it('exists and describes a live, custom-domain Worker with placeholder ids only', () => {
    expect(existsSync(pkg('wrangler.live.toml'))).toBe(true);
    const toml = read('wrangler.live.toml');
    expect(toml).toMatch(/^name = "cordis-accounts"$/m);
    expect(toml).toMatch(/^main = "src\/worker\.ts"$/m);
    expect(toml).toMatch(/^workers_dev = false$/m);
    expect(varOf(toml, 'CA_PROVIDERS')).toBe('live');
    const base = new URL(varOf(toml, 'CA_BASE_URL') ?? 'missing:');
    expect(base.protocol).toBe('https:');
    expect(base.pathname).toBe('/');
    expect(['127.0.0.1', 'localhost', '[::1]']).not.toContain(base.hostname);
    // A custom domain route for exactly that host; no zone id or account id committed.
    expect(toml).toMatch(new RegExp(`pattern = "${base.hostname.replaceAll('.', '\\.')}"[^\\n]*custom_domain = true`));
    expect(toml).not.toMatch(/^\s*account_id\s*=/m);
    expect(toml).not.toMatch(/zone_id\s*=/);
    for (const [, v] of toml.matchAll(/^\s*\w*_id\s*=\s*"([^"]*)"/gm)) expect(v).toMatch(/^[0-]+$/);
    // No mock endpoints, no secrets, no allow-list in committed vars.
    expect(toml).not.toMatch(/MOCK_/);
    expect(toml).not.toMatch(/CA_AUTH_SECRET\s*=|CLIENT_SECRET\s*=|CLIENT_ID\s*=|CA_SIGNIN_ALLOWLIST\s*=/);
    expect(varOf(toml, 'CA_GOOGLE_SIGNIN')).toBe('waitlist');
    // Same bindings as the local config, so the Worker code is unchanged.
    for (const b of ['binding = "DB"', 'binding = "BLOBS"', 'name = "DEVICE_POLL"', 'migrations_dir = "migrations"']) expect(toml).toContain(b);
  });
});

describe('deploy/github-app.json', () => {
  it('is a sign-in-only GitHub App manifest whose callback is the live base URL', () => {
    const base = new URL(varOf(read('wrangler.live.toml'), 'CA_BASE_URL') ?? 'missing:');
    const m = JSON.parse(read('deploy/github-app.json')) as Record<string, unknown>;
    expect(m.name).toBe('Agency accounts');
    expect(m.url).toBe(base.origin);
    expect(m.callback_urls).toEqual([`${base.origin}/api/auth/callback/github`]);
    expect(m.request_oauth_on_install).toBe(false);
    expect(m.default_permissions).toEqual({ emails: 'read' });
    expect(m.default_events).toEqual([]);
    expect(m.hook_attributes).toEqual({ url: `${base.origin}/hooks/github-unused`, active: false });
    expect(typeof m.public).toBe('boolean');
    expect(Object.keys(m).sort()).toEqual(['callback_urls', 'default_events', 'default_permissions', 'description', 'hook_attributes', 'name', 'public', 'request_oauth_on_install', 'url']);
  });
});

describe('deploy/secrets.names', () => {
  it('names exactly the secret bindings live mode needs, and nothing else', () => {
    const names = read('deploy/secrets.names').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    expect(names).toEqual(['CA_AUTH_SECRET', 'CA_GITHUB_CLIENT_ID', 'CA_GITHUB_CLIENT_SECRET', 'CA_SIGNIN_ALLOWLIST']);
  });
});

describe('scripts/deploy-dry-run.sh', () => {
  it('is executable and dry-runs the live config into .work/cf-live-bundle', () => {
    const p = pkg('scripts/deploy-dry-run.sh');
    expect(statSync(p).mode & 0o111).not.toBe(0);
    const s = read('scripts/deploy-dry-run.sh');
    expect(s).toContain('--dry-run');
    expect(s).toContain('--config wrangler.live.toml');
    expect(s).toMatch(/unset CLOUDFLARE_API_TOKEN/);
    expect(s).not.toMatch(/wrangler (secret|login|d1 migrations apply)/);
  });

  it('builds the live bundle without credentials', () => {
    const out = execFileSync('bash', [pkg('scripts/deploy-dry-run.sh')], { encoding: 'utf8', env: { ...process.env, CLOUDFLARE_API_TOKEN: '' }, timeout: 120_000 });
    expect(out).toMatch(/deploy-dry-run: .*cf-live-bundle\/worker\.js \d+ bytes/);
  }, 150_000);
});
