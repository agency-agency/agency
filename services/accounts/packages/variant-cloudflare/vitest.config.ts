// Two projects:
//   workers: tests run inside workerd (miniflare) through @cloudflare/vitest-plugin, against local
//            D1, R2 and Durable Object bindings from wrangler.toml. Nothing contacts Cloudflare.
//   node:    Node-side checks (committed Better Auth schema matches the frozen options, config placeholders).
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

process.env.WRANGLER_SEND_METRICS = 'false';
delete process.env.CLOUDFLARE_API_TOKEN;

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig(async () => {
  const migrations = await readD1Migrations(here('./migrations'));
  return {
    test: {
      projects: [
        {
          plugins: [
            cloudflareTest(({ inject }) => ({
              wrangler: { configPath: here('./wrangler.toml') },
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  // Generated per run; never committed.
                  CA_AUTH_SECRET: randomBytes(32).toString('base64url'),
                  CA_SERVICES: JSON.stringify([{ name: 'sync' }]),
                  MOCK_GOOGLE_ISSUER: inject('mockGoogleIssuer'),
                  MOCK_GITHUB_URL: inject('mockGithubUrl'),
                },
              },
            })),
          ],
          test: {
            name: 'workers',
            include: ['test/worker/**/*.test.ts'],
            globalSetup: [here('./test/global-setup.ts')],
            testTimeout: 30_000,
          },
        },
        { test: { name: 'node', include: ['test/node/**/*.test.ts'], environment: 'node' } },
      ],
    },
  };
});
