// The sign-in policy parser and its two pure helpers (src/policy.ts).
// Pure functions only: no Better Auth, no network.
import { describe, expect, it } from 'vitest';
import { OPEN_POLICY, SignInPolicyConfigError, isAllowed, parseSignInPolicy, signInOptions } from '../src/index.ts';

describe('parseSignInPolicy', () => {
  it('live mode refuses a missing or blank CA_SIGNIN_ALLOWLIST, naming the variable only', () => {
    for (const env of [{}, { CA_SIGNIN_ALLOWLIST: '' }, { CA_SIGNIN_ALLOWLIST: '   ' }, { CA_SIGNIN_ALLOWLIST: ' , ,' }]) {
      expect(() => parseSignInPolicy(env, 'live')).toThrow(SignInPolicyConfigError);
      expect(() => parseSignInPolicy(env, 'live')).toThrow(/CA_SIGNIN_ALLOWLIST/);
    }
  });

  it('mock mode defaults to open with Google enabled', () => {
    const p = parseSignInPolicy({}, 'mock');
    expect(p.allow).toBe('open');
    expect(p.google).toBe('enabled');
    expect(p.github).toBe('enabled');
  });

  it('live mode defaults Google to the waitlist', () => {
    expect(parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'open' }, 'live').google).toBe('waitlist');
  });

  it("accepts 'open' in any case with surrounding spaces", () => {
    expect(parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: ' OPEN ' }, 'live').allow).toBe('open');
  });

  it('parses a provider:subject list into a set, trimming and dropping blanks', () => {
    const p = parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: ' github:4100001 ,, github:4100002,google:100000000000000000001 ' }, 'live');
    expect(p.allow).not.toBe('open');
    expect([...(p.allow as ReadonlySet<string>)].sort()).toEqual(['github:4100001', 'github:4100002', 'google:100000000000000000001']);
  });

  it('refuses malformed entries, naming the 1-based entry position and not echoing the value', () => {
    for (const [value, position] of [
      ['github:4100001,gitlab:7', 2],
      ['github:abc', 1],
      ['github:0123', 1],
      ['4100001', 1],
      ['github:4100001,google:', 2],
      ['github:4100001,google:has space', 2],
    ] as const) {
      let error: unknown;
      try {
        parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: value }, 'live');
      } catch (e) {
        error = e;
      }
      expect(error, value).toBeInstanceOf(SignInPolicyConfigError);
      expect((error as Error).message).toContain(`entry ${position}`);
      expect((error as Error).message).not.toContain('gitlab');
      expect((error as Error).message).not.toContain('abc');
    }
  });

  it('reads CA_GOOGLE_SIGNIN enabled or waitlist, trimmed and lower-cased; refuses anything else', () => {
    expect(parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'open', CA_GOOGLE_SIGNIN: ' Enabled ' }, 'live').google).toBe('enabled');
    expect(parseSignInPolicy({ CA_GOOGLE_SIGNIN: 'waitlist' }, 'mock').google).toBe('waitlist');
    expect(parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'open', CA_GOOGLE_SIGNIN: '' }, 'live').google).toBe('waitlist');
    expect(() => parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'open', CA_GOOGLE_SIGNIN: 'maybe' }, 'live')).toThrow(/CA_GOOGLE_SIGNIN/);
  });
});

describe('isAllowed', () => {
  it('open admits any enabled provider identity', () => {
    expect(isAllowed(OPEN_POLICY, 'github', '4100001')).toBe(true);
    expect(isAllowed(OPEN_POLICY, 'google', '100000000000000000001')).toBe(true);
  });

  it('a list admits only the listed keys', () => {
    const p = parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'github:4100002', CA_GOOGLE_SIGNIN: 'enabled' }, 'live');
    expect(isAllowed(p, 'github', '4100002')).toBe(true);
    expect(isAllowed(p, 'github', '4100001')).toBe(false);
    expect(isAllowed(p, 'google', '4100002')).toBe(false);
  });

  it('a waitlisted provider is never admitted, even when open', () => {
    const p = parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'open' }, 'live');
    expect(isAllowed(p, 'google', '100000000000000000001')).toBe(false);
    expect(isAllowed(p, 'github', '4100001')).toBe(true);
  });
});

describe('signInOptions', () => {
  it('lists GitHub first, then Google with its state, and says whether the beta is invite-only', () => {
    expect(signInOptions(parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'github:4100002' }, 'live'))).toEqual({
      providers: [
        { provider: 'github', state: 'enabled' },
        { provider: 'google', state: 'waitlist' },
      ],
      inviteOnly: true,
    });
    expect(signInOptions(OPEN_POLICY)).toEqual({
      providers: [
        { provider: 'github', state: 'enabled' },
        { provider: 'google', state: 'enabled' },
      ],
      inviteOnly: false,
    });
  });

  it('never reveals who is on the list', () => {
    const json = JSON.stringify(signInOptions(parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'github:4100002' }, 'live')));
    expect(json).not.toContain('4100002');
  });
});
