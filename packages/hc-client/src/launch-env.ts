// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-env.ts
// Changed: imported SERVER_ENV from ./transport-spawn.ts, exported LAUNCH_BOUND, and renamed coreLaunchEnv to launchEnv.
/**
 * The environment a herdr-core that the floor starts runs in, once the user said yes. A core hands the environment
 * it started with to every terminal for as long as it lives, so what names the launching terminal or session rather
 * than the user would outlive both in every later terminal.
 */

import { SERVER_ENV } from './transport-spawn.ts'

/**
 * What names the launching terminal or session rather than the user: Bun's own switch to run as bare Bun, the pane
 * of another core this runs in (its terminal, that core's socket for its panes, its scope: a new core must not pass
 * on another core's pane), an SSH login's terminal and address, a terminal multiplexer, screen and an X window. A
 * core started over SSH would hand every terminal that login's agent socket and forwarded display, gone once the
 * login ends; a local one keeps the user's.
 */
export const LAUNCH_BOUND: ReadonlySet<string> = new Set([
  'BUN_BE_BUN',
  'HC_TERMINAL_ID',
  'HC_TERMINAL_SOCKET',
  'HC_SCOPE',
  'SSH_TTY',
  'SSH_CONNECTION',
  'SSH_CLIENT',
  'TM' + 'UX',
  'TM' + 'UX_PANE',
  'STY',
  'WINDOWID',
])

/**
 * The floor's own SSH askpass, as the askpass helper is handed to the ssh it starts: the token and the socket that
 * let a helper answer one connection's prompts. With them ssh is told to use that helper (SSH_ASKPASS, forced)
 * through a display that stands in for one.
 */
const ASKPASS_OWN: ReadonlySet<string> = new Set(['HERDR_ASKPASS_TOKEN', 'HERDR_ASKPASS_SOCKET'])
const ASKPASS_DISPLAY = 'herdr:0'

/**
 * `env` without the floor's askpass: its token and socket, and where they are set, the helper ssh was told to use
 * with them and the stand-in display. A user's own SSH_ASKPASS or DISPLAY, set without them, stays.
 */
export function withoutAskpass(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const ours = [...ASKPASS_OWN].some((name) => (env[name] ?? '') !== '')
  return Object.fromEntries(
    Object.entries(env).filter(([name, value]) =>
      !ASKPASS_OWN.has(name)
        && !(ours && (name === 'SSH_ASKPASS' || name === 'SSH_ASKPASS_REQUIRE' || (name === 'DISPLAY' && value === ASKPASS_DISPLAY)))),
  )
}

/**
 * `env` without this service's own variables (SERVER_ENV, as transport-spawn.ts keeps them from a core it starts),
 * without the askpass and without what names the launching terminal. HOME, the chosen core's HC_* and XDG_* stay:
 * they say which core starts.
 */
export function launchEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const overSsh = (env['SSH_CONNECTION'] ?? '') !== ''
  return Object.fromEntries(
    Object.entries(withoutAskpass(env)).filter((entry): entry is [string, string] => {
      const [name, value] = entry
      return value !== undefined && !SERVER_ENV.test(name) && !LAUNCH_BOUND.has(name)
        && !(overSsh && (name === 'SSH_AUTH_SOCK' || name === 'DISPLAY' || name === 'XAUTHORITY'))
    }),
  )
}
