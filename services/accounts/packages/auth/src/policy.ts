// Sign-in policy: who may sign in, and which providers are live or on a waitlist.
// Runtime-neutral (Web APIs only); the variants read it from their environment bindings.
//
// Two settings, both read from the variant's environment:
//
//   CA_SIGNIN_ALLOWLIST  'open' (anyone with an admitted provider identity), or a comma list of
//                        '<provider>:<subject>' entries, for example 'github:1234567,github:89'.
//                        GitHub subjects are the numeric user id; Google subjects are the OIDC `sub`.
//                        REQUIRED in live mode, with no default: an operator must say 'open' or name
//                        the people. Optional in mock mode, where it defaults to 'open'.
//   CA_GOOGLE_SIGNIN     'enabled' or 'waitlist'. Default 'waitlist' in live mode, 'enabled' in mock mode
//                        (the mock journeys sign in with mock Google).
//
// GitHub sign-in is always enabled. The allow-list holds identities of real people, so on a deployed
// service it is a secret binding, never a committed variable.
import type { Provider } from '@cordis-accounts/contracts';

export type ProviderState = 'enabled' | 'waitlist';

export interface SignInPolicy {
  /** 'open', or the admitted '<provider>:<subject>' keys. */
  readonly allow: 'open' | ReadonlySet<string>;
  readonly google: ProviderState;
  readonly github: 'enabled';
}

/** The public, credential-free description the sign-in page renders from (GET /v1/signin-options). */
export interface SignInOptions {
  /** Always GitHub first, then Google. */
  providers: Array<{ provider: Provider; state: ProviderState }>;
  /** True when an allow-list (not 'open') is in force. Never lists who is on it. */
  inviteOnly: boolean;
}

/** Refusal code for an identity that is not on the allow-list, or a provider on the waitlist. */
export const NOT_INVITED = 'not_invited';
export const WAITLISTED_PROVIDER = 'provider_waitlisted';

export const OPEN_POLICY: SignInPolicy = Object.freeze({ allow: 'open', google: 'enabled', github: 'enabled' }) as SignInPolicy;

export class SignInPolicyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInPolicyConfigError';
  }
}

export type SignInPolicyEnv = { CA_SIGNIN_ALLOWLIST?: unknown; CA_GOOGLE_SIGNIN?: unknown } & Record<string, unknown>;

/**
 * Parse the two settings above.
 *
 * - live mode and CA_SIGNIN_ALLOWLIST missing or blank: throw SignInPolicyConfigError whose message
 *   names CA_SIGNIN_ALLOWLIST (names only; never echo a value).
 * - 'open' (any case, surrounding spaces trimmed): allow = 'open'.
 * - Otherwise split on ',', trim each entry, drop empty entries; every entry must match
 *   /^github:[1-9][0-9]*$/ or /^google:[A-Za-z0-9_-]{1,255}$/, else throw naming the 1-based entry
 *   position (for example 'CA_SIGNIN_ALLOWLIST entry 2 is not provider:subject'). A list that is
 *   empty after dropping blanks also throws. Duplicates are fine (it is a set).
 * - CA_GOOGLE_SIGNIN: undefined or '' means the mode default; 'enabled' or 'waitlist' (trimmed,
 *   lower-cased) are accepted; anything else throws naming CA_GOOGLE_SIGNIN.
 */
export function parseSignInPolicy(env: SignInPolicyEnv, mode: 'mock' | 'live'): SignInPolicy {
  const githubEntry = /^github:[1-9][0-9]*$/;
  const googleEntry = /^google:[A-Za-z0-9_-]{1,255}$/;

  const required = 'CA_SIGNIN_ALLOWLIST is required: set it to "open" or a provider:subject list';
  const allowRaw = env.CA_SIGNIN_ALLOWLIST;
  const trimmed = typeof allowRaw === 'string' ? allowRaw.trim() : undefined;
  let allow: 'open' | ReadonlySet<string>;

  if (allowRaw !== undefined && trimmed === undefined) {
    throw new SignInPolicyConfigError(required);
  } else if (trimmed === undefined || trimmed === '') {
    // Missing or blank: an operator decision is required in live mode; mock mode defaults to open.
    if (mode === 'live') throw new SignInPolicyConfigError(required);
    allow = 'open';
  } else if (trimmed.toLowerCase() === 'open') {
    allow = 'open';
  } else {
    const entries = trimmed
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    // A value that is only separators is a list with nobody on it: refuse it in both modes rather
    // than fall back to 'open'.
    if (entries.length === 0) throw new SignInPolicyConfigError(required);
    const admitted = new Set<string>();
    entries.forEach((entry, index) => {
      if (!githubEntry.test(entry) && !googleEntry.test(entry)) {
        throw new SignInPolicyConfigError(`CA_SIGNIN_ALLOWLIST entry ${index + 1} is not provider:subject`);
      }
      admitted.add(entry);
    });
    allow = admitted;
  }

  const googleRaw = env.CA_GOOGLE_SIGNIN;
  let google: ProviderState;
  if (googleRaw === undefined || googleRaw === '') {
    google = mode === 'live' ? 'waitlist' : 'enabled';
  } else if (typeof googleRaw === 'string') {
    const normalized = googleRaw.trim().toLowerCase();
    if (normalized === 'enabled' || normalized === 'waitlist') {
      google = normalized;
    } else {
      throw new SignInPolicyConfigError('CA_GOOGLE_SIGNIN must be "enabled" or "waitlist"');
    }
  } else {
    throw new SignInPolicyConfigError('CA_GOOGLE_SIGNIN must be "enabled" or "waitlist"');
  }

  return { allow, google, github: 'enabled' };
}

/**
 * Whether this provider identity may sign in (new account, returning sign-in, or linking).
 * A provider in 'waitlist' state is never allowed. With allow = 'open' every enabled provider is
 * allowed; otherwise only `${provider}:${subject}` keys in the set.
 */
export function isAllowed(policy: SignInPolicy, provider: Provider, subject: string): boolean {
  if (provider === 'google' && policy.google === 'waitlist') return false;
  if (policy.allow === 'open') return true;
  return policy.allow.has(`${provider}:${subject}`);
}

/** The public projection served at GET /v1/signin-options. GitHub first, then Google. */
export function signInOptions(policy: SignInPolicy): SignInOptions {
  return {
    providers: [
      { provider: 'github', state: policy.github },
      { provider: 'google', state: policy.google },
    ],
    inviteOnly: policy.allow !== 'open',
  };
}
