// Live-mode providers: real endpoints live in the pinned Better Auth provider implementations.
// Tested only with stubbed exchanges and a local JWKS; never used with real provider accounts.
import { verifyGoogleIdToken, type GithubOptions, type GoogleOptions, type GoogleProfile } from 'better-auth/social-providers';

export const LIVE_ENV_KEYS = ['CA_GOOGLE_CLIENT_ID', 'CA_GOOGLE_CLIENT_SECRET', 'CA_GITHUB_CLIENT_ID', 'CA_GITHUB_CLIENT_SECRET'] as const;
export type LiveEnvKey = (typeof LIVE_ENV_KEYS)[number];
/** Works with Node's environment object, a Workers `env` binding, or a plain object. */
export type LiveEnv = Partial<Record<LiveEnvKey, string | undefined>> & Record<string, unknown>;
export type GithubAppType = 'github-app' | 'oauth-app';

export interface LiveProviders {
  mode: 'live';
  genericOAuth: [];
  socialProviders: { google?: GoogleOptions; github: GithubOptions };
  githubAppType: GithubAppType;
}

export class LiveProvidersConfigError extends Error {
  readonly missing: LiveEnvKey[];
  constructor(missing: LiveEnvKey[]) {
    // Names only, never values.
    super(`live providers need ${missing.join(', ')} in the environment`);
    this.name = 'LiveProvidersConfigError';
    this.missing = missing;
  }
}

export function liveProviders(env: LiveEnv): LiveProviders {
  // Google is configured only when CA_GOOGLE_SIGNIN is 'enabled'; unset or 'waitlist' needs the GitHub pair alone.
  const googleOn = typeof env.CA_GOOGLE_SIGNIN === 'string' && env.CA_GOOGLE_SIGNIN.trim().toLowerCase() === 'enabled';
  const needed = LIVE_ENV_KEYS.filter((k) => googleOn || !k.startsWith('CA_GOOGLE_'));
  const missing = needed.filter((k) => {
    const v = env[k];
    return typeof v !== 'string' || v.trim() === '';
  });
  if (missing.length) throw new LiveProvidersConfigError(missing);
  const get = (k: LiveEnvKey) => (env[k] as string).trim();
  const githubAppType = env.CA_GITHUB_APP_TYPE ?? 'github-app';
  if (githubAppType !== 'github-app' && githubAppType !== 'oauth-app') {
    // The operator chooses the registration type later; don't guess from a client id.
    throw new Error('CA_GITHUB_APP_TYPE must be github-app or oauth-app');
  }
  return {
    mode: 'live',
    genericOAuth: [],
    githubAppType,
    socialProviders: {
      // Better Auth 1.7.17 verifies client-submitted id_tokens, but its authorization-code
      // callback only decodes them. Verify that path explicitly before trusting any claim.
      ...(googleOn ? { google: {
        clientId: get('CA_GOOGLE_CLIENT_ID'),
        clientSecret: get('CA_GOOGLE_CLIENT_SECRET'),
        prompt: 'select_account',
        getUserInfo: async (tokens) => {
          if (!tokens.idToken) return null;
          const claims = await verifyGoogleIdToken({ token: tokens.idToken, audience: get('CA_GOOGLE_CLIENT_ID') });
          if (!claims || typeof claims.sub !== 'string' || !claims.sub) return null;
          return {
            user: {
              name: typeof claims.name === 'string' ? claims.name : 'Agency account',
              email: typeof claims.email === 'string' ? claims.email : null,
              emailVerified: claims.email_verified === true,
              image: typeof claims.picture === 'string' ? claims.picture : undefined,
            },
            data: claims as unknown as GoogleProfile,
          };
        },
      } } : {}),
      // Subject: built-in accountSubject = numeric `id`, stored as String(id).
      // GitHub Apps use configured fine-grained permissions instead of OAuth scopes.
      github: { clientId: get('CA_GITHUB_CLIENT_ID'), clientSecret: get('CA_GITHUB_CLIENT_SECRET'), disableDefaultScope: githubAppType === 'github-app' },
    },
  };
}
