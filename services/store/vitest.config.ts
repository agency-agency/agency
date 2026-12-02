// Donor: services/accounts/packages/variant-cloudflare/vitest.config.ts (this repository, at d531ba1): two projects,
//   workers: tests run inside workerd (miniflare) through @cloudflare/vitest-plugin, against the local KV binding of
//            wrangler.toml and a publish secret made for the run. Nothing contacts Cloudflare.
//   node:    Node-side checks of the two wrangler configs, deploy/secrets.names and the live bundle.
// As services/accounts/vitest.config.ts does for that service, this file also stops vitest's upward search for a config
// at the service, so the repository root's config is never loaded. The aliases are wrangler.toml's `[alias]`.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

process.env.WRANGLER_SEND_METRICS = 'false';
delete process.env.CLOUDFLARE_API_TOKEN;

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: here('./wrangler.toml') },
            // Generated per run; never committed.
            miniflare: { bindings: { STORE_PUBLISH_SECRET: randomBytes(32).toString('base64url') } },
          }),
        ],
        resolve: {
          alias: {
            semver: here('./node_modules/semver/index.js'),
            '@agency-agency/plugin-market-index': here('../../packages/util/plugin-market-index/src/index.ts'),
          },
        },
        test: { name: 'workers', include: ['test/worker/**/*.test.ts'], testTimeout: 60_000 },
      },
      { test: { name: 'node', include: ['test/node/**/*.test.ts'], environment: 'node' } },
    ],
  },
});
