// The code-level twin of the rule that tests never reach the live runtime (Ovis test-session.ts names the same
// idea): a process that says it is a test refuses to connect to, or spawn a client for, the user's own hc core.

type Env = Record<string, string | undefined>

/**
 * Whether this process asked for an isolated core: a vitest worker, the hc sandbox (`HC_SANDBOX_ROOT`), or
 * `FLOOR_TEST_HC=1`. `FLOOR_ALLOW_LIVE_HC=1` lifts it (a person's deliberate act, never set by a test).
 */
export function liveCoreRefused(env: Env = process.env): boolean {
  if (env['FLOOR_ALLOW_LIVE_HC'] === '1') return false
  return Boolean(env['VITEST'] || env['HC_SANDBOX_ROOT'] || env['FLOOR_TEST_HC'] === '1')
}
