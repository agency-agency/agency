// The Better Auth 1.7.29 options factory, runtime-neutral.
// The same factory serves node:sqlite (Kysely) and D1: `database` is passed in.
import type { BetterAuthOptions } from 'better-auth';
import { FRESH_SIGNIN_SECONDS } from '@cordis-accounts/contracts';
import type { GoogleOptions } from 'better-auth/social-providers';
import { bearer } from 'better-auth/plugins/bearer';
import { deviceAuthorization } from 'better-auth/plugins/device-authorization';
import { genericOAuth, type GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import { generateId, identityOf, isAdmittedProvider, placeholderEmail, type ProfileIdentity } from './identity.ts';
import type { LiveProviders } from './live.ts';
import type { MockProviders } from './mock.ts';

export type AuthDatabase = NonNullable<BetterAuthOptions['database']>;
export type AuthProviders = MockProviders | LiveProviders;

export interface AuthHooks {
  databaseHooks?: BetterAuthOptions['databaseHooks'];
  /**
   * Called with the identity each provider callback proves (sign-in and link alike), before Better Auth looks up
   * its user: the place to refresh the stored login, name and avatar. A throw refuses the sign-in.
   */
  onProfile?: (identity: ProfileIdentity) => Promise<void>;
  /**
   * Called when a signed-in user's link callback proved `identity`, before Better Auth checks whether another user
   * holds it (it then refuses the link): the place to offer taking that other account over.
   */
  onLink?: (userId: string, identity: ProfileIdentity) => Promise<void>;
}

export interface CreateAuthOptionsInput {
  /** Any database Better Auth accepts: a Kysely dialect, `{ db: Kysely, type }`, `{ dialect, type }`, a D1 binding, node:sqlite DatabaseSync. */
  database: AuthDatabase;
  baseURL: string;
  /** At least 32 characters; generated per run, never committed. */
  secret: string;
  providers: AuthProviders;
  hooks?: AuthHooks;
  /** Request headers that carry the client's address, first match wins (Cloudflare: `cf-connecting-ip`). */
  ipAddressHeaders?: string[];
  /** Extra trusted origins (the service origin from baseURL is always trusted). */
  trustedOrigins?: string[];
  /** OAuth device clients admitted by /device/code. */
  deviceClientIds?: string[];
}

export const DEVICE_CLIENT_ID = 'cordis-host';
export const COOKIE_PREFIX = 'ca';
/**
 * Browser and server sessions alike: each use renews a session once a day (SESSION_UPDATE_AGE) to last
 * SESSION_EXPIRES_IN from then, so a session lapses only after six months without use.
 */
export const SESSION_EXPIRES_IN = 60 * 60 * 24 * 180;
export const SESSION_UPDATE_AGE = 60 * 60 * 24;
/** How long a device code (and its approval link) lives. */
export const DEVICE_CODE_EXPIRES_IN = '15m';

/**
 * Better Auth routes the service does not serve (answered 404). Deletion is `DELETE /v1/me` only; sessions are
 * listed and revoked through `/v1/sessions`; provider tokens are not kept, so there is nothing to hand out.
 */
export const DISABLED_AUTH_PATHS = [
  '/delete-user',
  '/delete-user/callback',
  '/list-sessions',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/account-info',
  '/get-access-token',
  '/refresh-token',
] as const;

/** Provider tokens the service never stores: it uses a provider only to learn who signed in. */
const NO_PROVIDER_TOKENS = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
} as const;

/** Refusal code returned by validateUserInfo for anything but google/github OAuth. */
export const UNKNOWN_PROVIDER = 'unknown_provider';

export function createAuthOptions(input: CreateAuthOptionsInput) {
  const { database, providers } = input;
  const hooks: AuthHooks = input.hooks ?? {};
  if (!database) throw new Error('createAuthOptions: database is required');
  const baseURL = new URL(input.baseURL); // throws on a malformed baseURL
  if (baseURL.protocol !== 'http:' && baseURL.protocol !== 'https:') throw new Error('createAuthOptions: baseURL must be http(s)');
  if (typeof input.secret !== 'string' || input.secret.length < 32) throw new Error('createAuthOptions: secret must be at least 32 characters');
  if (providers.mode !== 'mock' && providers.mode !== 'live') throw new Error('createAuthOptions: providers must come from mockProviders() or liveProviders()');

  const deviceClients = new Set(input.deviceClientIds ?? [DEVICE_CLIENT_ID]);

  // Identity policy on top of each provider's own mapping: never let the provider email drive identity,
  // and never store it. Each callback hands the proved identity to onProfile.
  const mapFor = (provider: 'google' | 'github') => async (profile: Record<string, unknown>) => {
    const identity = identityOf(provider, profile); // refuses a malformed provider subject before user creation
    await hooks.onProfile?.(identity);
    return { email: placeholderEmail(), emailVerified: true };
  };

  const genericConfig: GenericOAuthConfig[] = providers.genericOAuth.map((c) => {
    if (!isAdmittedProvider(c.providerId)) throw new Error(`createAuthOptions: provider ${c.providerId} is not admitted`);
    const map = mapFor(c.providerId);
    return { ...c, mapProfileToUser: (p) => map(p as Record<string, unknown>) };
  });

  const socialProviders =
    providers.mode === 'live'
      ? {
          google: {
            ...providers.socialProviders.google,
            mapProfileToUser: (p: object) => mapFor('google')(p as Record<string, unknown>),
            // A custom getUserInfo replaces the provider's built-in mapping, so apply our
            // no-email-identity rule after the explicit JWKS verification in liveProviders.
            getUserInfo: async (tokens: Parameters<NonNullable<GoogleOptions['getUserInfo']>>[0]) => {
              const result = await providers.socialProviders.google.getUserInfo!(tokens);
              return result ? { ...result, user: { ...result.user, ...(await mapFor('google')(result.data as unknown as Record<string, unknown>)) } } : null;
            },
          },
          github: { ...providers.socialProviders.github, mapProfileToUser: (p: object) => mapFor('github')(p as Record<string, unknown>) },
        }
      : {};

  const serviceURL = baseURL.origin + (baseURL.pathname === '/' ? '' : baseURL.pathname.replace(/\/+$/, ''));
  return {
    appName: 'cordis-accounts',
    database,
    baseURL: serviceURL,
    basePath: '/api/auth',
    secret: input.secret,
    trustedOrigins: [baseURL.origin, ...(input.trustedOrigins ?? [])],
    telemetry: { enabled: false },
    emailAndPassword: { enabled: false },
    socialProviders,
    plugins: [
      // Always registered so the plugin set (and the inferred API type) is identical in both modes;
      // in live mode its config is empty.
      genericOAuth({ config: genericConfig }),
      deviceAuthorization({
        verificationUri: '/device',
        expiresIn: DEVICE_CODE_EXPIRES_IN,
        interval: '5s',
        userCodeLength: 8,
        validateClient: (clientId: string) => deviceClients.has(clientId),
      }),
      bearer(),
    ],
    account: {
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        allowDifferentEmails: true,
        allowUnlinkingAll: false,
        trustedProviders: [],
      },
    },
    user: {
      deleteUser: { enabled: false },
      validateUserInfo: async ({
        user,
        source,
      }: {
        user?: { id?: string | undefined } | undefined;
        source: { action?: string | undefined; method: string; oauth?: { providerId: string; profile?: Record<string, unknown> | undefined } | undefined };
      }) => {
        const provider = source.oauth?.providerId;
        if (source.method !== 'oauth' || !isAdmittedProvider(provider)) {
          return { error: UNKNOWN_PROVIDER, errorDescription: 'Only Google and GitHub sign-in is admitted.' };
        }
        if (source.action === 'link-account' && hooks.onLink && user?.id && source.oauth?.profile) {
          await hooks.onLink(user.id, identityOf(provider, source.oauth.profile));
        }
        return undefined;
      },
    },
    session: { expiresIn: SESSION_EXPIRES_IN, updateAge: SESSION_UPDATE_AGE, freshAge: FRESH_SIGNIN_SECONDS },
    disabledPaths: [...DISABLED_AUTH_PATHS],
    // A failed callback, and Better Auth's own error page, go to the sign-in page, which shows only the texts it knows
    // for a code. Better Auth's page would show the caller's error_description on the service's origin.
    onAPIError: { errorURL: `${serviceURL}/signin` },
    databaseHooks: {
      ...hooks.databaseHooks,
      account: {
        ...hooks.databaseHooks?.account,
        // Never store a provider's access, refresh or ID token.
        create: { ...hooks.databaseHooks?.account?.create, before: async (account) => ({ data: { ...account, ...NO_PROVIDER_TOKENS } }) },
        update: { ...hooks.databaseHooks?.account?.update, before: async (account) => ({ data: { ...account, ...NO_PROVIDER_TOKENS } }) },
      },
    },
    advanced: {
      database: { generateId },
      cookiePrefix: COOKIE_PREFIX,
      ...(input.ipAddressHeaders ? { ipAddress: { ipAddressHeaders: input.ipAddressHeaders } } : {}),
    },
  } satisfies BetterAuthOptions;
}

export type CordisAuthOptions = ReturnType<typeof createAuthOptions>;
