// Mock-mode providers: generic-oauth configs for the local mock Google (OIDC) and mock GitHub
// (OAuth 2 + REST) from packages/mock-providers. Same callback route and the same stored
// providerId/accountId columns as the live built-in providers.
import type { GenericOAuthConfig, GenericOAuthUserInfo } from 'better-auth/plugins/generic-oauth';
import { decodeJwtPayload } from './identity.ts';

export const MOCK_GOOGLE_CLIENT_ID = 'mock-google';
export const MOCK_GITHUB_CLIENT_ID = 'mock-github';
/** Not a secret: the mocks accept it, and nothing real ever sees it. */
export const MOCK_CLIENT_SECRET = 'mock';

export interface MockProviderUrls {
  /** Mock Google issuer, e.g. `http://127.0.0.1:4810` (discovery at `/.well-known/openid-configuration`). */
  googleIssuer: string;
  /** Mock GitHub base, e.g. `http://127.0.0.1:4811` (`/login/oauth/*` and `/user`). */
  githubUrl: string;
  /** Mock GitHub REST base when it differs from `githubUrl` (real GitHub splits them). */
  githubApiUrl?: string;
}

export interface MockProviders {
  mode: 'mock';
  genericOAuth: GenericOAuthConfig<'google' | 'github'>[];
  socialProviders: Record<string, never>;
}

function trimSlash(u: string): string {
  const url = new URL(u); // throws on a malformed URL
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`mock provider URL must be http(s): ${u}`);
  return url.toString().replace(/\/+$/, '');
}

export function mockProviders(urls: MockProviderUrls): MockProviders {
  const issuer = trimSlash(urls.googleIssuer);
  const gh = trimSlash(urls.githubUrl);
  const ghApi = trimSlash(urls.githubApiUrl ?? urls.githubUrl);

  const google: GenericOAuthConfig<'google'> = {
    providerId: 'google',
    name: 'Google (mock)',
    discoveryUrl: `${issuer}/.well-known/openid-configuration`,
    // The id_token is verified against the discovery JWKS (issuer, audience, nonce) by
    // generic-oauth before getUserInfo runs; refuse to start without a usable JWKS.
    requireIdTokenVerification: true,
    clientId: MOCK_GOOGLE_CLIENT_ID,
    clientSecret: MOCK_CLIENT_SECRET,
    scopes: ['openid', 'profile'],
    pkce: true,
    // Subject = verified id_token `sub`.
    accountSubject: ({ tokens, profile }) => {
      if (tokens.idToken) {
        const sub = decodeJwtPayload(tokens.idToken).sub;
        if (typeof sub === 'string' && sub) return sub;
      }
      return String(profile.sub ?? '');
    },
    getUserInfo: async (tokens): Promise<GenericOAuthUserInfo | null> => {
      if (!tokens.idToken) return null;
      const c = decodeJwtPayload(tokens.idToken);
      if (typeof c.sub !== 'string' || !c.sub) return null;
      return {
        ...c,
        sub: c.sub,
        id: c.sub,
        name: typeof c.name === 'string' ? c.name : undefined,
        email: typeof c.email === 'string' ? c.email : null,
        emailVerified: c.email_verified === true,
        image: typeof c.picture === 'string' ? c.picture : undefined,
      };
    },
  };

  const github: GenericOAuthConfig<'github'> = {
    providerId: 'github',
    name: 'GitHub (mock)',
    authorizationUrl: `${gh}/login/oauth/authorize`,
    tokenUrl: `${gh}/login/oauth/access_token`,
    userInfoUrl: `${ghApi}/user`,
    clientId: MOCK_GITHUB_CLIENT_ID,
    clientSecret: MOCK_CLIENT_SECRET,
    // None, like the live GitHub App (no permissions): the public profile only, so `/user/emails` is refused.
    scopes: [],
    pkce: false,
    // Subject = String(numeric id), never the login or email.
    accountSubject: ({ profile }) => {
      const id = profile.id;
      if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
      if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) return id;
      return '';
    },
    getUserInfo: async (tokens) => githubUser(ghApi, tokens.accessToken),
  };

  return { mode: 'mock', genericOAuth: [google, github], socialProviders: {} };
}

interface GithubUserJson {
  id: number;
  login: string;
  name?: string | null;
  email?: string | null;
  avatar_url?: string;
}
interface GithubEmailJson {
  email: string;
  primary: boolean;
  verified: boolean;
}

/**
 * GitHub-shaped `GET /user`, then `GET /user/emails` as Better Auth's GitHub provider does. A refusal of the
 * second (a GitHub App without the e-mail permission) is not an error: sign-in keys on the numeric id.
 */
export async function githubUser(apiBase: string, accessToken: string | undefined): Promise<GenericOAuthUserInfo | null> {
  if (!accessToken) return null;
  const headers = { authorization: `Bearer ${accessToken}`, accept: 'application/vnd.github+json', 'user-agent': 'cordis-accounts' };
  const res = await fetch(`${apiBase}/user`, { headers, redirect: 'manual' });
  if (!res.ok) return null;
  const u = (await res.json()) as GithubUserJson;
  if (typeof u.id !== 'number' || !Number.isSafeInteger(u.id) || u.id <= 0) return null;
  let email = u.email ?? null;
  let emailVerified = false;
  const er = await fetch(`${apiBase}/user/emails`, { headers, redirect: 'manual' });
  if (er.ok) {
    const emails = (await er.json()) as GithubEmailJson[];
    if (Array.isArray(emails)) {
      if (!email) email = (emails.find((e) => e.primary) ?? emails[0])?.email ?? null;
      emailVerified = emails.find((e) => e.email === email)?.verified ?? false;
    }
  }
  return {
    id: String(u.id),
    login: u.login,
    name: u.name || u.login,
    email,
    emailVerified,
    image: u.avatar_url,
  };
}
