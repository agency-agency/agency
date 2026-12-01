/**
 * Failure scenarios (`--fail <scenario>`). Each mock applies the ones that make sense for it.
 * - wrong_state:   the authorize redirect carries a state that does not match the one sent
 * - expired_code:  the token endpoint refuses the (otherwise valid) code as expired
 * - userinfo_500:  the userinfo endpoint (Google /userinfo, GitHub /user and /user/emails) answers 500
 * - email_changed: same subject, different email than the fixture (the service must key on subject, not email)
 * - email_null:    GitHub only: /user returns `email: null` (private email); /user/emails still lists it
 * - emails_forbidden: GitHub only: /user/emails answers 403, as GitHub does for a GitHub App without the e-mail permission
 */
export const FAIL_SCENARIOS = ['wrong_state', 'expired_code', 'userinfo_500', 'email_changed', 'email_null', 'emails_forbidden'] as const;
export type FailScenario = (typeof FAIL_SCENARIOS)[number];

export function parseFail(value: string | null | undefined): FailScenario | null {
  if (value === undefined || value === null || value === '' || value === 'none') return null;
  if ((FAIL_SCENARIOS as readonly string[]).includes(value)) return value as FailScenario;
  throw new Error(`unknown --fail scenario '${value}' (expected one of ${FAIL_SCENARIOS.join(', ')})`);
}

/** Email used by the email_changed scenario: still synthetic, still @example.invalid. */
export function changedEmail(key: string): string {
  return `${key}-changed@example.invalid`;
}

export function mangleState(state: string): string {
  return `${state}-mismatch`;
}
