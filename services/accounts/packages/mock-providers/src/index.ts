import { CONTRACTS_VERSION, type SyntheticUser } from '@cordis-accounts/contracts';
import type { FailScenario } from './fail.ts';
import { startMockGitHub, type MockGitHub } from './github.ts';
import { startMockGoogle, type MockClient, type MockGoogle } from './google.ts';
import { startMockRegistry, type MockRegistry, type RegistryPackageInput } from './registry.ts';

export const contractsVersion: string = CONTRACTS_VERSION;

export { FAIL_SCENARIOS, parseFail, changedEmail, type FailScenario } from './fail.ts';
export { startMockGoogle, type MockGoogle, type MockGoogleOptions, type MockClient } from './google.ts';
export { startMockGitHub, type MockGitHub, type MockGitHubOptions, type MockGitHubProfile } from './github.ts';
export {
  startMockRegistry,
  packDir,
  readFileFromTgz,
  type MockRegistry,
  type MockRegistryOptions,
  type RegistryEntry,
  type RegistryPackageInput,
} from './registry.ts';
export { loadFixtureUsers, findUser } from './users.ts';
export { assertLoopback } from './net.ts';

export type FailSetting = FailScenario | null | { google?: FailScenario | null; github?: FailScenario | null };

export interface StartMocksOptions {
  /** Default 0 (OS-assigned). PLAN defaults are 4810/4811/4820; the demo passes free ports. */
  googlePort?: number;
  githubPort?: number;
  registryPort?: number;
  /** Packages served by the read-only registry. Omitted: the registry still runs, serving nothing (404s). */
  registry?: { packages: RegistryPackageInput[] };
  /** Loopback host. Only 127.0.0.1, ::1 or localhost are accepted. */
  host?: string;
  fail?: FailSetting;
  users?: SyntheticUser[];
  googleClient?: MockClient;
  githubClient?: MockClient;
}

export interface Mocks {
  google: { issuer: string; url: string; clientId: string; clientSecret: string; handle: MockGoogle };
  github: { url: string; clientId: string; clientSecret: string; handle: MockGitHub };
  registry: { url: string; packages: MockRegistry['packages']; handle: MockRegistry };
  /** Set a failure scenario on both providers (or one, with the object form). null clears. */
  setFail(fail: FailSetting): void;
  /** Make the next authorize requests pick this user without the picker (null restores the picker). */
  setAutoPick(provider: 'google' | 'github', userKey: string | null): void;
  stop(): Promise<void>;
}

function splitFail(f: FailSetting | undefined): { google: FailScenario | null; github: FailScenario | null } {
  if (f === undefined || f === null) return { google: null, github: null };
  if (typeof f === 'string') return { google: f, github: f };
  return { google: f.google ?? null, github: f.github ?? null };
}

/** Start mock Google (OIDC), mock GitHub (OAuth 2 + REST) and the read-only mock npm registry, all on loopback. */
export async function startMocks(opts: StartMocksOptions = {}): Promise<Mocks> {
  const host = opts.host ?? '127.0.0.1';
  const fail = splitFail(opts.fail);
  const started: Array<{ stop(): Promise<void> }> = [];
  try {
    const google = await startMockGoogle({ port: opts.googlePort ?? 0, host, users: opts.users, client: opts.googleClient, fail: fail.google });
    started.push(google);
    const github = await startMockGitHub({ port: opts.githubPort ?? 0, host, users: opts.users, client: opts.githubClient, fail: fail.github });
    started.push(github);
    const registry = await startMockRegistry({ port: opts.registryPort ?? 0, host, packages: opts.registry?.packages ?? [] });
    started.push(registry);
    return {
      google: { issuer: google.issuer, url: google.url, clientId: google.client.clientId, clientSecret: google.client.clientSecret, handle: google },
      github: { url: github.url, clientId: github.client.clientId, clientSecret: github.client.clientSecret, handle: github },
      registry: { url: registry.url, packages: registry.packages, handle: registry },
      setFail(f) {
        const s = splitFail(f);
        google.setFail(s.google);
        github.setFail(s.github);
      },
      setAutoPick(provider, key) {
        (provider === 'google' ? google : github).setAutoPick(key);
      },
      async stop() {
        await Promise.all(started.map((s) => s.stop()));
      },
    };
  } catch (err) {
    await Promise.allSettled(started.map((s) => s.stop()));
    throw err;
  }
}
