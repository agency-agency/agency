// Usage: node src/cli.ts [--google-port N] [--github-port N] [--registry-port N] [--package <dir|file.tgz>]...
//                        [--fail <scenario> | --fail google:<scenario> | --fail github:<scenario>]
// Prints one JSON line with the URLs, then serves until SIGINT/SIGTERM. Loopback only.
import { parseArgs } from 'node:util';
import { parseFail, type FailScenario } from './fail.ts';
import { startMocks, type RegistryPackageInput } from './index.ts';

const { values } = parseArgs({
  options: {
    'google-port': { type: 'string', default: process.env.CA_MOCK_GOOGLE_PORT ?? '0' },
    'github-port': { type: 'string', default: process.env.CA_MOCK_GITHUB_PORT ?? '0' },
    'registry-port': { type: 'string', default: process.env.CA_MOCK_REGISTRY_PORT ?? '0' },
    package: { type: 'string', multiple: true, default: [] },
    fail: { type: 'string', multiple: true, default: [] },
  },
});

const fail: { google?: FailScenario | null; github?: FailScenario | null } = {};
for (const f of values.fail) {
  const m = /^(google|github):(.+)$/.exec(f);
  if (m) fail[m[1] as 'google' | 'github'] = parseFail(m[2]);
  else fail.google = fail.github = parseFail(f);
}
const packages: RegistryPackageInput[] = values.package.map((p) => (p.endsWith('.tgz') ? { tarballPath: p } : { dir: p }));

const mocks = await startMocks({
  googlePort: Number(values['google-port']),
  githubPort: Number(values['github-port']),
  registryPort: Number(values['registry-port']),
  registry: { packages },
  fail,
});
console.log(
  JSON.stringify({
    google: { issuer: mocks.google.issuer, clientId: mocks.google.clientId },
    github: { url: mocks.github.url, clientId: mocks.github.clientId },
    registry: { url: mocks.registry.url, packages: mocks.registry.packages.map((p) => `${p.name}@${p.version}`) },
    fail,
  }),
);
const shutdown = () => void mocks.stop().then(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
