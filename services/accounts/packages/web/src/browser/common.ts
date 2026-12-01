// Pieces shared by every page: the mode banner.
import { getJson } from './api.ts';
import type { PageEnv } from './dom.ts';

export const MOCK_BANNER_TEXT =
  'Mock mode: Google and GitHub here are local mock providers. No real Google or GitHub sign-in takes place.';
export const UNREACHABLE_BANNER_TEXT = 'The account service is not answering. Your tools keep working without an account.';

export interface Health {
  ok: boolean;
  mode: 'mock' | 'live';
  version?: string;
}

/** Shows the banner from GET /v1/health: always in mock mode, and when the service does not answer. */
export async function mountBanner(env: PageEnv): Promise<Health | null> {
  const el = env.document.getElementById('mode-banner');
  let health: Health | null = null;
  try {
    health = await getJson<Health>(env, '/v1/health');
  } catch {
    health = null;
  }
  if (!el) return health;
  if (!health) {
    el.textContent = UNREACHABLE_BANNER_TEXT;
    el.className = 'banner banner-error';
    el.hidden = false;
  } else if (health.mode === 'mock') {
    el.textContent = MOCK_BANNER_TEXT;
    el.className = 'banner banner-mock';
    el.dataset.mode = 'mock';
    el.hidden = false;
  } else {
    el.hidden = true;
  }
  return health;
}
