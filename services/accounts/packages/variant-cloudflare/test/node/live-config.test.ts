// The live deployment description is committed, complete and still secret-free, and a
// deploy dry-run builds it without contacting Cloudflare. Nothing here deploys or registers anything.
//   wrangler.live.toml    the live Worker config (CA_PROVIDERS=live, https CA_BASE_URL, custom domain, D1 id)
//   deploy/github-app.json the GitHub App manifest the operator registers
//   deploy/secrets.names  the secret binding names `wrangler secret put` must receive, one per line
//   scripts/deploy-dry-run.sh  `wrangler deploy --dry-run --config wrangler.live.toml`
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LIVE_ENV_KEYS, MOCK_GITHUB_CLIENT_ID, MOCK_GOOGLE_CLIENT_ID } from '@cordis-accounts/auth';

const pkg = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string) => readFileSync(pkg(p), 'utf8');
const varOf = (toml: string, name: string) => new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, 'm').exec(toml)?.[1];

describe('wrangler.live.toml', () => {
  it('describes the live agency-accounts Worker on its custom domain, with its D1 database and no other id', () => {
    expect(existsSync(pkg('wrangler.live.toml'))).toBe(true);
    const toml = read('wrangler.live.toml');
    expect(toml).toMatch(/^name = "agency-accounts"$/m);
    expect(toml).toMatch(/^main = "src\/worker\.ts"$/m);
    expect(toml).toMatch(/^workers_dev = false$/m);
    // An existing Worker keeps its Version URL setting unless the config names one: off, so no version answers on
    // workers.dev beside the custom domain.
    expect(toml).toMatch(/^preview_urls = false$/m);
    expect(varOf(toml, 'CA_PROVIDERS')).toBe('live');
    expect(varOf(toml, 'CA_BASE_URL')).toBe('https://account.agency.agency');
    // A custom domain (not a zone route) for exactly that host; no zone id or account id committed.
    expect(toml).toMatch(/^routes = \[\n  \{ pattern = "account\.agency\.agency", custom_domain = true \},\n\]$/m);
    expect(toml).not.toMatch(/^\s*account_id\s*=/m);
    expect(toml).not.toMatch(/zone_id\s*=|zone_name\s*=/);
    expect(toml).toMatch(/^\[observability\]\nenabled = true$/m);
    expect(toml).toMatch(/^database_name = "agency-accounts"$/m);
    expect([...toml.matchAll(/^\s*(\w*_id)\s*=\s*"([^"]*)"/gm)].map((m) => [m[1], m[2]])).toEqual([
      ['database_id', '8239e457-6f21-4a7a-8b58-a6ae6c83b727'],
      ['namespace_id', '1001'],
    ]);
    // No mock endpoints, no secrets in committed vars.
    expect(toml).not.toMatch(/MOCK_/);
    expect(toml).not.toMatch(/CA_AUTH_SECRET\s*=|CLIENT_SECRET\s*=|CLIENT_ID\s*=/);
    expect(toml).not.toMatch(/CA_GOOGLE_SIGNIN|CA_SIGNIN_ALLOWLIST/);
    expect(toml).not.toMatch(/r2_buckets/);
    // The rate-limit binding (client address keys) and the daily clean-up cron.
    expect(toml).toMatch(/^\[\[ratelimits\]\]\nname = "RATE_LIMIT"\nnamespace_id = "1001"\nsimple = \{ limit = 20, period = 60 \}$/m);
    expect(toml).toMatch(/^\[triggers\]\ncrons = \["0 4 \* \* \*"\]$/m);
    // Same bindings as the local config, so the Worker code is unchanged.
    for (const b of ['binding = "DB"', 'name = "DEVICE_POLL"', 'migrations_dir = "migrations"']) expect(toml).toContain(b);
  });
});

describe('deploy/github-app.json', () => {
  it('is a public, sign-in-only GitHub App manifest: no permissions, no events, webhook off, callback on the live base URL', () => {
    const base = new URL(varOf(read('wrangler.live.toml'), 'CA_BASE_URL') ?? 'missing:');
    const m = JSON.parse(read('deploy/github-app.json')) as Record<string, unknown>;
    expect(m.name).toBe('agency.agency');
    expect(m.url).toBe('https://account.agency.agency');
    expect(m.url).toBe(base.origin);
    expect(m.callback_urls).toEqual(['https://account.agency.agency/api/auth/callback/github']);
    expect(m.request_oauth_on_install).toBe(false);
    expect(m.public).toBe(true);
    expect(m.default_permissions).toEqual({});
    expect(m.default_events).toEqual([]);
    expect(m.hook_attributes).toEqual({ url: `${base.origin}/hooks/github-unused`, active: false });
    expect(m.description).toMatch(/public GitHub identity only/);
    expect(Object.keys(m).sort()).toEqual(['callback_urls', 'default_events', 'default_permissions', 'description', 'hook_attributes', 'name', 'public', 'request_oauth_on_install', 'url']);
  });
});

describe('deploy/secrets.names', () => {
  it('names exactly the secret bindings live mode reads, and nothing else', () => {
    const names = read('deploy/secrets.names').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    expect(names).toEqual(['CA_AUTH_SECRET', 'CA_GITHUB_CLIENT_ID', 'CA_GITHUB_CLIENT_SECRET', 'CA_GOOGLE_CLIENT_ID', 'CA_GOOGLE_CLIENT_SECRET']);
    expect(names.slice(1).sort()).toEqual([...LIVE_ENV_KEYS].sort());
    // The live config requires the same names, so a deploy refuses to go out while one is not set on the Worker.
    const required = /^\[secrets\]\nrequired = \[([^\]]*)\]$/m.exec(read('wrangler.live.toml'))?.[1];
    expect(required?.split(',').map((n) => n.trim().replace(/^"|"$/g, ''))).toEqual(names);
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

  it('builds the live bundle without credentials; the local entry and the mock providers are not in it', () => {
    const out = execFileSync('bash', [pkg('scripts/deploy-dry-run.sh')], { encoding: 'utf8', env: { ...process.env, CLOUDFLARE_API_TOKEN: '' }, timeout: 120_000 });
    expect(out).toMatch(/deploy-dry-run: .*cf-live-bundle\/worker\.js \d+ bytes/);
    const bundle = readFileSync(pkg('../../.work/cf-live-bundle/worker.js'), 'utf8');
    expect(bundle).toContain('CA_PROVIDERS must be live');
    for (const text of ['dev-worker', '(mock)', 'MOCK_GOOGLE_ISSUER', 'MOCK_GITHUB_URL', MOCK_GOOGLE_CLIENT_ID, MOCK_GITHUB_CLIENT_ID]) expect(bundle, text).not.toContain(text);
  }, 150_000);
});
