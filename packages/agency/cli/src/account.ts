// Donors: tailscale v1.98.10 cmd/tailscale/cli/up.go (777: `"\nTo authenticate, visit:\n\n\t%s\n\n"` to Stderr; 738-744: `Success.` to Stderr, only when that message was printed earlier; no browser is opened), cmd/tailscale/cli/status.go (262-271: `Logged out.` and `Log in at: <url>` printed with outln, to Stdout, then exit 1; 241-243: a running node's lines are columns with two spaces between them) and cmd/tailscale/cli/logout.go (38-43: nothing is printed on success).
// Changed: new file. It prints what the three account verbs of packages/agency/account answer, as tailscale prints for `up`, `status` and `logout`. A signed-in `status` prints the account's display name and the device's alias in two columns (tailscale prints its peers as columns: device, then owner); the error state, which tailscale has no counterpart to, prints the account if there is one and then `<code>: <message>`, and exits 1 as every state but signed in does (decision: status exits 1 in every state but signed in).
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The verbs this file prints for. */
export const ACCOUNT_VERBS: ReadonlySet<string> = new Set(['login', 'logout', 'status'])

/** What `login` prints, to stderr, when the core sends the address to open (up.go:777); null when a notification carries none. */
export function loginNotice(params: unknown): string | null {
  if (!isRecord(params) || typeof params.url !== 'string') return null
  return `\nTo authenticate, visit:\n\n\t${params.url}\n\n`
}

/** What a verb printed and how it ends. */
export interface AccountOutcome {
  /** For stdout, with its newline; absent when nothing is printed there. */
  out?: string
  /** For stderr, with its newline; absent when nothing is printed there. */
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
  if (verb === 'logout') return { code: 0 }
  if (verb === 'login') return printedNotice ? { err: 'Success.\n', code: 0 } : { code: 0 }
  return statusOutcome(isRecord(result) ? result : {}, json)
}

function statusOutcome(view: Record<string, unknown>, json: boolean): AccountOutcome {
  const state = view.state
  const signedIn = state === 'signed-in' || state === 'device-registered'
  const code = signedIn ? 0 : 1
  if (json) return { out: `${JSON.stringify(view, null, 2)}\n`, code }
  const account = isRecord(view.account) && typeof view.account.displayName === 'string' ? view.account.displayName : undefined
  const device = isRecord(view.device) && typeof view.device.alias === 'string' ? view.device.alias : undefined
  if (signedIn) return { out: `${[account, device].filter(part => part !== undefined).join('  ')}\n`, code }
  if (state === 'error') {
    const failure = isRecord(view.lastError) ? `${String(view.lastError.code)}: ${String(view.lastError.message)}` : undefined
    return { out: `${[account, failure].filter(line => line !== undefined).join('\n')}\n`, code }
  }
  // signed-out, or signing-in, which tailscale also calls logged out (status.go:262-271).
  const url = isRecord(view.signin) && typeof view.signin.url === 'string' ? view.signin.url : undefined
  return { out: `Logged out.${url === undefined ? '' : `\nLog in at: ${url}`}\n`, code }
}
