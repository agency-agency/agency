// The Better Auth 1.7.17 options factory, runtime-neutral.
// The same factory serves node:sqlite, Postgres/PGlite (Kysely) and D1: `database` is passed in.
import type { BetterAuthOptions, User } from 'better-auth';
import { bearer } from 'better-auth/plugins/bearer';
import { deviceAuthorization } from 'better-auth/plugins/device-authorization';
import { genericOAuth, type GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import { openAPI } from 'better-auth/plugins/open-api';
import { generateId, isAdmittedProvider, placeholderEmail, subjectOf } from './identity.ts';
import type { LiveProviders } from './live.ts';
import type { MockProviders } from './mock.ts';
import { isAllowed, NOT_INVITED, OPEN_POLICY, WAITLISTED_PROVIDER, type SignInPolicy } from './policy.ts';

export type AuthDatabase = NonNullable<BetterAuthOptions['database']>;
export type AuthProviders = MockProviders | LiveProviders;

export interface AuthHooks {
  /** The account-deletion cascade (devices, snapshots, link meta). Required: deletion must cascade. */
  beforeDelete: (user: User, request?: Request) => Promise<void>;
  afterDelete?: (user: User, request?: Request) => Promise<void>;
  databaseHooks?: BetterAuthOptions['databaseHooks'];
}

export interface CreateAuthOptionsInput {
  /** Any database Better Auth accepts: a Kysely dialect, `{ db: Kysely, type }`, `{ dialect, type }`, a D1 binding, node:sqlite DatabaseSync. */
  database: AuthDatabase;
  baseURL: string;
  /** At least 32 characters; generated per run, never committed. */
  secret: string;
  providers: AuthProviders;
  hooks: AuthHooks;
  /** Extra trusted origins (the service origin from baseURL is always trusted). */
  trustedOrigins?: string[];
  /** OAuth device clients admitted by /device/code. */
  deviceClientIds?: string[];
  /**
   * Who may sign in and which providers are live (src/policy.ts). Default OPEN_POLICY.
   * Enforced in validateUserInfo for create-user, link-account and sign-in.
   */
  policy?: SignInPolicy;
}

export const DEVICE_CLIENT_ID = 'cordis-host';
export const COOKIE_PREFIX = 'ca';
export const SESSION_EXPIRES_IN = 60 * 60 * 24 * 30;
export const SESSION_UPDATE_AGE = 60 * 60 * 24;

/** Refusal code returned by validateUserInfo for anything but google/github OAuth. */
export const UNKNOWN_PROVIDER = 'unknown_provider';

export function createAuthOptions(input: CreateAuthOptionsInput) {
  const { database, providers, hooks } = input;
  const policy = input.policy ?? OPEN_POLICY;
  if (!database) throw new Error('createAuthOptions: database is required');
  const baseURL = new URL(input.baseURL); // throws on a malformed baseURL
  if (baseURL.protocol !== 'http:' && baseURL.protocol !== 'https:') throw new Error('createAuthOptions: baseURL must be http(s)');
  if (typeof input.secret !== 'string' || input.secret.length < 32) throw new Error('createAuthOptions: secret must be at least 32 characters');
  if (!hooks || typeof hooks.beforeDelete !== 'function') throw new Error('createAuthOptions: hooks.beforeDelete (deletion cascade) is required');
  if (providers.mode !== 'mock' && providers.mode !== 'live') throw new Error('createAuthOptions: providers must come from mockProviders() or liveProviders()');

  const deviceClients = new Set(input.deviceClientIds ?? [DEVICE_CLIENT_ID]);

  // Identity policy on top of each provider's own mapping: never let the provider email drive identity.
  const mapFor = (provider: 'google' | 'github') => (profile: Record<string, unknown>) => {
    subjectOf(provider, profile); // refuse a malformed provider subject before user creation
    return { email: placeholderEmail(), emailVerified: true };
  };

  const genericConfig: GenericOAuthConfig[] = providers.genericOAuth.map((c) => {
    if (!isAdmittedProvider(c.providerId)) throw new Error(`createAuthOptions: provider ${c.providerId} is not admitted`);
    const map = mapFor(c.providerId);
    return { ...c, mapProfileToUser: (p) => map(p as Record<string, unknown>) };
  });

  const googleLive = providers.mode === 'live' ? providers.socialProviders.google : undefined;
  const socialProviders =
    providers.mode === 'live'
      ? {
          // Google is configured only while it is enabled (liveProviders omits it on the waitlist).
          ...(googleLive
            ? {
                google: {
                  ...googleLive,
                  mapProfileToUser: (p: object) => mapFor('google')(p as Record<string, unknown>),
                  // A custom getUserInfo replaces the provider's built-in mapping, so apply our
                  // no-email-identity rule after the explicit JWKS verification in liveProviders.
                  getUserInfo: async (tokens: Parameters<NonNullable<typeof googleLive.getUserInfo>>[0]) => {
                    const result = await googleLive.getUserInfo!(tokens);
                    return result ? { ...result, user: { ...result.user, ...mapFor('google')(result.data as unknown as Record<string, unknown>) } } : null;
                  },
                },
              }
            : {}),
          github: { ...providers.socialProviders.github, mapProfileToUser: (p: object) => mapFor('github')(p as Record<string, unknown>) },
        }
      : {};

  return {
    appName: 'cordis-accounts',
    database,
    baseURL: baseURL.origin + (baseURL.pathname === '/' ? '' : baseURL.pathname.replace(/\/+$/, '')),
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
        expiresIn: '30m',
        interval: '5s',
        userCodeLength: 8,
        validateClient: (clientId: string) => deviceClients.has(clientId),
      }),
      bearer(),
      openAPI(),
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
      deleteUser: { enabled: true, beforeDelete: hooks.beforeDelete, ...(hooks.afterDelete ? { afterDelete: hooks.afterDelete } : {}) },
      validateUserInfo: ({ source }: { source: { method: string; oauth?: { providerId: string; profile?: Record<string, unknown> | undefined } | undefined } }) => {
        const provider = source.oauth?.providerId;
        if (source.method !== 'oauth' || !isAdmittedProvider(provider)) {
          return { error: UNKNOWN_PROVIDER, errorDescription: 'Only Google and GitHub sign-in is admitted.' };
        }
        // Sign-in policy: runs for create-user, link-account and sign-in.
        if (provider === 'google' && policy.google === 'waitlist') {
          return { error: WAITLISTED_PROVIDER, errorDescription: 'Google sign-in is on the waitlist.' };
        }
        // The subject (from the raw provider profile) is needed only to match a named allow-list.
        const subject = policy.allow === 'open' ? '' : subjectOf(provider, source.oauth?.profile ?? {});
        if (!isAllowed(policy, provider, subject)) {
          return { error: NOT_INVITED, errorDescription: 'This identity is not on the allow-list.' };
        }
        return undefined;
      },
    },
    session: { expiresIn: SESSION_EXPIRES_IN, updateAge: SESSION_UPDATE_AGE },
    ...(hooks.databaseHooks ? { databaseHooks: hooks.databaseHooks } : {}),
    advanced: {
      database: { generateId },
      cookiePrefix: COOKIE_PREFIX,
    },
  } satisfies BetterAuthOptions;
}

export type CordisAuthOptions = ReturnType<typeof createAuthOptions>;
