// Donors: tailscale v1.98.10 cmd/tailscale/cli/up.go (777: `"\nTo authenticate, visit:\n\n\t%s\n\n"` to Stderr; 738-744: `Success.` to Stderr, only when that message was printed earlier; 505: `too many non-flag arguments: %q`; 595-605 and 805-811 with main.go:23: Ctrl-C cancels the watch and its error `context canceled` is printed; no browser is opened), cmd/tailscale/cli/status.go (78: `unexpected non-flag arguments to 'tailscale status'`; 88-101: `--json` prints the state indented by two spaces with no newline after it, and exits 0; 138-154: health lines `# Health check:` and `#     - <message>`, printed before the description when the state is not a running one; 262-271: `Logged out.` and `Log in at: <url>` printed with outln, to Stdout, then exit 1; 157-240: a running node's row is tab-terminated cells through tabwriter with padding 2, hostname then owner then OS; 246-249: health lines after the rows), cmd/tailscale/cli/logout.go (38-43: `too many non-flag arguments: %q`; nothing is printed on success) and cmd/tailscale/main.go (an error is printed alone on stderr, exit 1).
// Changed: new file. It prints what the three account verbs of packages/agency/account answer, as tailscale prints for `up`, `status` and `logout`. A signed-in `status` prints one row: the device's alias, the account's display name and the platform, in tailscale's hostname, owner and OS columns (there is no address and no connection status to print); the error state, which tailscale has no name for, prints tailscale's health lines with the state's message: after the row when there is an account, before `Logged out.` when there is none. It exits 0 when there is an account, as tailscale's status of a running node with health lines does (status.go:246-249), and 1 when there is none (decision: the account verbs follow tailscale, exit codes included). `login --json` prints the same text as `login`: tailscale's JSON for `up` names its own backend states, which the account has no counterpart to. `login` while signed in prints `Already signed in as <name>.` (or `Already signed in.`) on stderr and exits 0, whatever `--json` says, as `login` ignores it; `logout --mode remove` prints one line on stderr when the device's own profile was put back; the value of `--mode` is not counted as an extra word.
import { isRecord } from './render.ts'

/** The verbs this file prints for. */
export const ACCOUNT_VERBS: ReadonlySet<string> = new Set(['login', 'logout', 'status'])

/** What `login` prints, to stderr, when the core sends the address to open (up.go:777); null when a notification carries none. */
export function loginNotice(params: unknown): string | null {
  if (!isRecord(params) || typeof params.url !== 'string') return null
  return `\nTo authenticate, visit:\n\n\t${params.url}\n\n`
}

/** What a verb printed and how it ends. */
export interface AccountOutcome {
  /** For stdout, as printed; absent when nothing is printed there. */
  out?: string
  /** For stderr, as printed; absent when nothing is printed there. */
  err?: string
  code: 0 | 1
}

/**
 * The end of one account verb.
 * @param verb `login`, `logout` or `status`.
 * @param result What the core answered.
 * @param printedNotice Whether `login` printed the address earlier (up.go:738: `Success.` only then).
 * @param json Print the answer as JSON instead of text (status only).
 */
export function accountOutcome(verb: string, result: unknown, printedNotice: boolean, json: boolean): AccountOutcome {
  if (verb === 'logout') return isRecord(result) && result.profileReset === true ? { err: 'Signed out; this device\'s own profile is back. Restart agency to load it.\n', code: 0 } : { code: 0 }
  if (verb === 'login') {
    // Already signed in: one line saying who, exit 0, as tailscale up, gh auth login and every other login do. No browser flow, no refusal.
    if (isRecord(result) && result.alreadySignedIn === true) {
      const name = isRecord(result.account) && typeof result.account.displayName === 'string' ? result.account.displayName : undefined
      return { err: name === undefined ? 'Already signed in.\n' : `Already signed in as ${name}.\n`, code: 0 }
    }
    return printedNotice ? { err: 'Success.\n', code: 0 } : { code: 0 }
  }
  return statusOutcome(isRecord(result) ? result : {}, json)
}

/** A failure the core answered for an account verb: the message alone, as tailscale's main prints an error (main.go). */
export function accountFailure(message: string): string {
  return `${message}\n`
}

/** What an interrupted account verb prints: `login` waits for the sign-in, and tailscale's Ctrl-C of it ends with the cancelled watch's error (up.go:805-811, main.go:23). */
export function accountInterrupt(verb: string): string | undefined {
  return verb === 'login' ? 'context canceled\n' : undefined
}

/**
 * Words after an account verb that are not flags, refused before the core is asked, as tailscale refuses them (up.go:505, logout.go:40, status.go:78).
 * @returns The line to print on stderr, or undefined when there are none.
 */
export function accountUsage(binName: string, verb: string, words: readonly string[]): string | undefined {
  // `logout --mode remove`: the value of the one flag the verb takes is not an extra word.
  const extra = words.filter((word, at) => !word.startsWith('-') && !(verb === 'logout' && words[at - 1] === '--mode'))
  if (extra.length === 0) return undefined
  if (verb === 'status') return `unexpected non-flag arguments to '${binName} status'\n`
  return `too many non-flag arguments: [${extra.map(word => JSON.stringify(word)).join(' ')}]\n`
}

/** One row as tabwriter prints it with padding 2 (status.go:157): every cell is followed by two spaces. */
const row = (cells: readonly string[]): string => `${cells.map(cell => `${cell}  `).join('')}\n`

/** Health lines (status.go:138-143). */
const health = (message: string): string => `# Health check:\n#     - ${message}\n`

function statusOutcome(view: Record<string, unknown>, json: boolean): AccountOutcome {
  // status.go:88-101: the JSON path prints and returns before the state is looked at.
  if (json) return { out: JSON.stringify(view, null, 2), code: 0 }
  const state = view.state
  const account = isRecord(view.account) && typeof view.account.displayName === 'string' ? view.account.displayName : undefined
  const alias = isRecord(view.device) && typeof view.device.alias === 'string' ? view.device.alias : undefined
  const platform = isRecord(view.device) && typeof view.device.platform === 'string' ? view.device.platform : undefined
  const self = (): string => row([alias ?? '-', account ?? '-', platform ?? '-'])
  if (state === 'signed-in' || state === 'device-registered') return { out: self(), code: 0 }
  if (state === 'error') {
    const message = isRecord(view.lastError) && typeof view.lastError.message === 'string' ? view.lastError.message : undefined
    const lines = message === undefined ? '' : health(message)
    if (account !== undefined) return { out: `${self()}${lines === '' ? '' : `\n${lines}`}`, code: 0 }
    return { out: `${lines === '' ? '' : `${lines}\n`}Logged out.\n`, code: 1 }
  }
  // signed-out, or signing-in, which tailscale also calls logged out (status.go:262-271).
  const url = isRecord(view.signin) && typeof view.signin.url === 'string' ? view.signin.url : undefined
  return { out: `Logged out.${url === undefined ? '' : `\nLog in at: ${url}`}\n`, code: 1 }
}
