// Donor: services/accounts/packages/variant-cloudflare/test/node/config.test.ts and test/node/live-config.test.ts (this
// repository, at d531ba1): wrangler.toml carries placeholders only; the live description is committed, complete and
// secret-free; deploy/secrets.names names what the live config requires; a deploy dry run builds the live Worker without
// contacting Cloudflare; the Worker sources stay runtime-neutral. Nothing here deploys anything.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const pkg = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string) => readFileSync(pkg(p), 'utf8');
const ALIAS = '[alias]\n"semver" = "semver"\n"@agency-agency/plugin-market-index" = "../../packages/util/plugin-market-index/src/index.ts"\n';
const LIVE_KV_ID = '7e16053066c14d3297e6cb5c1801037d';

describe('wrangler.toml', () => {
  it('is local only: a placeholder KV id, no account, no route, no secret', () => {
    const toml = read('wrangler.toml');
    expect(toml).toMatch(/^name = "agency-store"$/m);
    expect(toml).toMatch(/^main = "src\/worker\.ts"$/m);
    expect(toml).toMatch(/^workers_dev = false$/m);
    expect(toml).toContain('[[kv_namespaces]]\nbinding = "STORE"\nid = "00000000000000000000000000000000"\n');
    for (const m of toml.matchAll(/^\s*(\w*id)\s*=\s*"([^"]*)"/gm)) expect(m[2]).toMatch(/^0+$/);
    expect(toml).not.toMatch(/^\s*account_id\s*=/m);
    expect(toml).not.toMatch(/^\s*(routes?|route)\s*=/m);
    expect(toml).not.toMatch(/STORE_PUBLISH_SECRET\s*=/);
    expect(toml).toContain(ALIAS);
  });
});

describe('wrangler.live.toml', () => {
  it('describes the live agency-store Worker on its custom domain, with its KV namespace and no other id', () => {
    const toml = read('wrangler.live.toml');
    expect(toml).toMatch(/^name = "agency-store"$/m);
    expect(toml).toMatch(/^main = "src\/worker\.ts"$/m);
    expect(toml).toMatch(/^workers_dev = false$/m);
    expect(toml).toMatch(/^preview_urls = false$/m);
    // A custom domain (not a zone route) for exactly that host; no zone id or account id committed.
    expect(toml).toMatch(/^routes = \[\n  \{ pattern = "store\.agency\.agency", custom_domain = true \},\n\]$/m);
    expect(toml).not.toMatch(/^\s*account_id\s*=/m);
    expect(toml).not.toMatch(/zone_id\s*=|zone_name\s*=/);
    expect(toml).toMatch(/^\[observability\]\nenabled = true$/m);
    expect(toml).toContain(`[[kv_namespaces]]\nbinding = "STORE"\nid = "${LIVE_KV_ID}"\n`);
    expect([...toml.matchAll(/^\s*(\w*id)\s*=\s*"([^"]*)"/gm)].map((m) => [m[1], m[2]])).toEqual([['id', LIVE_KV_ID]]);
    expect(toml).not.toMatch(/STORE_PUBLISH_SECRET\s*=/);
    expect(toml).not.toMatch(/^\[vars\]/m);
    // The same alias as the local config, so the bundle a deploy builds is the one the tests ran.
    expect(toml).toContain(ALIAS);
  });
});

describe('deploy/secrets.names', () => {
  it('names the one secret, which the live config requires', () => {
    const names = read('deploy/secrets.names').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    expect(names).toEqual(['STORE_PUBLISH_SECRET']);
    const required = /^\[secrets\]\nrequired = \[([^\]]*)\]$/m.exec(read('wrangler.live.toml'))?.[1];
    expect(required?.split(',').map((n) => n.trim().replace(/^"|"$/g, ''))).toEqual(names);
    expect(read('src/store.ts')).toContain('STORE_PUBLISH_SECRET');
  });
});

describe('src', () => {
  it('has no node: imports and no process. (Workers runtime, Web APIs only)', () => {
    for (const f of readdirSync(pkg('src')).filter((x) => x.endsWith('.ts'))) {
      const s = read(`src/${f}`);
      expect(s, f).not.toMatch(/(?:from|import)\s*\(?\s*['"]node:/);
      expect(s, f).not.toMatch(/\bprocess\./);
    }
  });
});

describe('scripts/deploy-dry-run.sh', () => {
  it('is executable and dry-runs the live config without credentials', () => {
    expect(statSync(pkg('scripts/deploy-dry-run.sh')).mode & 0o111).not.toBe(0);
    const s = read('scripts/deploy-dry-run.sh');
    expect(s).toContain('--dry-run');
    expect(s).toContain('--config wrangler.live.toml');
    expect(s).toMatch(/unset CLOUDFLARE_API_TOKEN/);
    expect(s).not.toMatch(/wrangler (secret|login|kv)/);
  });

  it('builds the live bundle: the lifted validator and list reader are in it, and it exports the handler only', () => {
    const out = execFileSync('bash', [pkg('scripts/deploy-dry-run.sh')], { encoding: 'utf8', env: { ...process.env, CLOUDFLARE_API_TOKEN: '' }, timeout: 120_000 });
    expect(out).toMatch(/deploy-dry-run: \.work\/live-bundle\/worker\.js \d+ bytes/);
    const bundle = read('.work/live-bundle/worker.js');
    for (const text of ['must be a lowercase 40-hex-digit commit SHA', 'not an npm package name or an https Git repository URL', 'a package name, not a repository address']) expect(bundle, text).toContain(text);
    // workerd refuses a main module that exports anything but handlers.
    expect([...bundle.matchAll(/^export\s*\{([^}]*)\}/gm)].map((m) => m[1]!.trim())).toEqual([expect.stringMatching(/^\w+ as default$/)]);
  }, 150_000);
});
