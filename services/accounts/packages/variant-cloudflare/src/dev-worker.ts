// Local entry (wrangler.toml `main`): the Worker of worker.ts for `wrangler dev --local`, the workerd tests and the
// bundle check, which also signs in with the mock Google and GitHub of packages/mock-providers (CA_PROVIDERS=mock, the
// default here). Never deployed: wrangler.live.toml builds worker.ts, and the live bundle holds no mock provider.
import { liveProviders, mockProviders, type AuthProviders } from '@cordis-accounts/auth';
import type { Env } from './service.ts';
import { workerOf } from './worker.ts';

export { DevicePollLimiter } from './poll-limiter.ts';

function providersOf(env: Env): AuthProviders {
  const mode = env.CA_PROVIDERS ?? env.CA_MODE ?? 'mock';
  if (mode === 'live') return liveProviders(env as unknown as Record<string, unknown>);
  if (mode !== 'mock') throw new Error('CA_PROVIDERS must be mock or live');
  if (!env.MOCK_GOOGLE_ISSUER || !env.MOCK_GITHUB_URL) throw new Error('mock mode needs MOCK_GOOGLE_ISSUER and MOCK_GITHUB_URL');
  return mockProviders({ googleIssuer: env.MOCK_GOOGLE_ISSUER, githubUrl: env.MOCK_GITHUB_URL });
}

export default workerOf(providersOf);
