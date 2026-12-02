// Donors: tailscale v1.98.10 cmd/tailscale/cli/up.go (777: `"\nTo authenticate, visit:\n\n\t%s\n\n"` to Stderr; 738-744: `Success.` to Stderr, only when that message was printed earlier; 505: `too many non-flag arguments: %q`; 595-605 and 805-811 with main.go:23: Ctrl-C cancels the watch and its error `context canceled` is printed; no browser is opened), cmd/tailscale/cli/status.go (78: `unexpected non-flag arguments to 'tailscale status'`; 88-101: `--json` prints the state indented by two spaces and exits 0 (tailscale ends it with no newline; agency ends it with one, as its other `--json` output does); 138-154: health lines `# Health check:` and `#     - <message>`, printed before the description when the state is not a running one; 262-271: `Logged out.` and `Log in at: <url>` printed with outln, to Stdout, then exit 1; 157-240: a running node's row is tab-terminated cells through tabwriter with padding 2, hostname then owner then OS; 246-249: health lines after the rows), cmd/tailscale/cli/logout.go (38-43: `too many non-flag arguments: %q`; nothing is printed on success) and cmd/tailscale/main.go (an error is printed alone on stderr, exit 1).
// Changed: new file. It prints what the three account verbs of packages/agency/account answer, as tailscale prints for `up`, `status` and `logout`. A signed-in `status` prints, one per line, who is signed in (`<login>@github`, else the display name), the service address, this server's alias and platform, the state of the plugin list sync (in sync at its revision, or what waits and what failed, with the plugins installed without their repository read and the third-party ones) and the keys the account's plugins expect that this machine lacks (tailscale prints a table of machines; the account has one server, so there is none); the error state, which tailscale has no name for, prints tailscale's health lines with the state's message: after the lines when there is an account, before `Logged out.` when there is none. It exits 0 when there is an account, as tailscale's status of a running node with health lines does (status.go:246-249), and 1 when there is none (decision: the account verbs follow tailscale, exit codes included). `login --json` prints the same text as `login`: tailscale's JSON for `up` names its own backend states, which the account has no counterpart to. `logout` prints nothing on success, as tailscale does; when no one was signed in it says `Already logged out.`, and when the service did not answer it says so (the credential is forgotten all the same), both on stderr with exit 0 (decision: the account scope asks that a logout of a signed-out server say so). A signed-out `status` after the server was signed out from the account's side (removed from the account, or the sign-in lapsed: the code `revoked`) prints the reason as a health line before `Logged out.`. `login` while signed in prints `Already signed in as <name>.` (the identity, else the display name; or `Already signed in.`) on stderr and exits 0, whatever `--json` says, as `login` ignores it. A plugin left off the account is named with the reason in words (`LEFT_OFF`, `CHECKED`), where the sync's own codes (`git-not-pinned`, `alias`, a service check such as `location`) are what `--json` still answers. A plugin that did not install, start or replace this server's copy is named with the plugin manager's code in words (`FAILURES`).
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
  if (verb === 'logout') {
    if (isRecord(result) && result.alreadySignedOut === true) return { err: 'Already logged out.\n', code: 0 }
    if (isRecord(result) && result.serviceRevoked === false) {
      return { err: 'Logged out here. The account service did not answer, so this server may still be listed on the account page.\n', code: 0 }
    }
    return { code: 0 }
  }
  if (verb === 'login') {
    // Already signed in: one line saying who, exit 0, as tailscale up, gh auth login and every other login do. No browser flow, no refusal.
    if (isRecord(result) && result.alreadySignedIn === true) {
      const name = nameOf(result.account)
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
  const extra = words.filter(word => !word.startsWith('-'))
  if (extra.length === 0) return undefined
  if (verb === 'status') return `unexpected non-flag arguments to '${binName} status'\n`
  return `too many non-flag arguments: [${extra.map(word => JSON.stringify(word)).join(' ')}]\n`
}

/** How the person is named: the identity (`<login>@github`), else the display name. */
function nameOf(account: unknown): string | undefined {
  if (!isRecord(account)) return undefined
  if (typeof account.identity === 'string' && account.identity !== '') return account.identity
  return typeof account.displayName === 'string' ? account.displayName : undefined
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
const problems = (value: unknown): Array<{ name: string; reason: string }> => Array.isArray(value)
  ? value.filter(isRecord).flatMap(item => typeof item.name === 'string' && typeof item.reason === 'string' ? [{ name: item.name, reason: item.reason }] : [])
  : []

/** Why this server's plugin is left off the account's list, in words: the sync's codes for what a list cannot hold. */
const LEFT_OFF: Record<string, string> = {
  'invalid-spec': 'its install spec could not be read',
  tarball: 'it was installed from a tarball address, which an account cannot list',
  alias: 'it was installed under another package\'s name, which an account cannot list',
  'git-not-pinned': 'its Git address names no commit; install it again from a full commit to list it',
  'git-path': 'it came from a folder inside a Git repository, which an account cannot list',
  credentials: 'its address carries a user name, password or token, and those never leave this server',
}

/** What the account service checks in an entry, in words, for the check its refusal names. */
const CHECKED: Record<string, string> = {
  shape: 'entry',
  name: 'name',
  duplicate: 'name, which the list already holds',
  spec: 'version',
  location: 'address',
  credentials: 'address, which carries a credential',
}

/** The plugin manager's codes for why an install did not end well, in words (its kinds of failure, and the codes of a change that did not apply). */
const FAILURES: Record<string, string> = {
  'pnpm-missing': 'pnpm is not installed on this server',
  timeout: 'it took too long',
  'not-found': 'the package is not in the registry',
  'no-matching-version': 'the registry has no version that matches',
  network: 'the registry did not answer',
  'disk-full': 'the disk is full',
  permission: 'permission was denied',
  'build-blocked': 'it needs a build step that is not allowed',
  integrity: 'the download failed its integrity check',
  unknown: 'pnpm failed and did not say why',
  'operation-error': 'the plugin manager reported an error; the core\'s log has the details',
  'not-bundle': 'the package is not an agency plugin',
  'already-installed': 'a plugin of that name is already installed',
  'invalid-spec': 'its install spec could not be read',
  'ambiguous-install': 'the install did not add exactly one package',
  'incompatible-version': 'it does not support this version of agency',
  'unsupported-platform': 'it does not support this server\'s platform',
  'unexpected-package': 'the package that installed is not the one the account lists',
  'management-required': 'agency needs it to manage its plugins',
  'not-removable': 'this server\'s copy cannot be removed',
  'stop-profile': 'this server\'s copy can only be removed while agency is stopped',
  'bundle-in-use': 'this server\'s copy is still running',
  cancelled: 'it was cancelled',
  failed: 'it failed',
}

/** A failed plugin's reason with the plugin manager's bare codes put in words; what is already a sentence is left as it is. */
const failedWords = (reason: string): string => reason
  // The sync's own word for a Git commit that installed another package than the one listed: the code, then that package's name.
  .replace(/: unexpected-package ([^\s;]+)(?=;|$)/g, (_all, other: string) => `: the package that installed is ${other}, not the one the account lists`)
  .replace(/^((?:did not install|did not start|did not replace this server's copy|could not be switched o(?:n|ff)): )([a-z-]+)(?=;|$)/, (_all, head: string, code: string) => `${head}${FAILURES[code] ?? code}`)
  .replace(/(this server's copy did not come back: )([a-z-]+)$/, (_all, head: string, code: string) => `${head}${FAILURES[code] ?? code}`)

const leftOffWords = (reason: string): string => {
  if (reason.startsWith('refused: ')) {
    const said = reason.slice('refused: '.length)
    return CHECKED[said] === undefined ? said : `the account service did not accept its ${CHECKED[said]}`
  }
  return LEFT_OFF[reason] ?? reason
}

/** The lines about the plugin list sync of a signed-in server. */
function syncLines(plugins: unknown): string {
  if (!isRecord(plugins)) return 'Plugins: not read from the account yet.\n'
  const revision = typeof plugins.revision === 'number' ? plugins.revision : null
  const pending = strings(plugins.pending)
  const failed = problems(plugins.failed)
  const left = problems(plugins.notListed)
  if (revision === null && pending.length === 0 && failed.length === 0) return 'Plugins: not read from the account yet.\n'
  const at = revision === null ? '' : ` at revision ${String(revision)}`
  const third = strings(plugins.thirdParty)
  const index = typeof plugins.index === 'string' ? plugins.index : undefined
  const detail = [
    ...failed.map(item => `  ${item.name}: ${failedWords(item.reason)}\n`),
    ...left.map(item => `  ${item.name}: left off the account (${leftOffWords(item.reason)})\n`),
    ...third.map(name => `  ${name}: third-party\n`),
    ...index !== undefined && third.length > 0 ? [`  agency's index could not be read (${index}): every plugin that is not a folder shows as third-party\n`] : [],
  ].join('')
  if (pending.length > 0) return `Plugins: not in sync${at}; waiting to send: ${pending.join(', ')}.\n${detail}`
  if (failed.length > 0) return `Plugins: not in sync${at}:\n${detail}`
  return `Plugins: in sync${at}.\n${detail}`
}

/** The keys the account's plugins expect that this machine does not have. */
function keyLines(missing: unknown): string {
  const keys = Array.isArray(missing) ? missing.filter(isRecord).flatMap(item => typeof item.plugin === 'string' && typeof item.key === 'string' ? [`  ${item.plugin}: ${item.key}\n`] : []) : []
  return keys.length === 0 ? '' : `Missing keys:\n${keys.join('')}`
}

/** Health lines (status.go:138-143). */
const health = (message: string): string => `# Health check:\n#     - ${message}\n`

function statusOutcome(view: Record<string, unknown>, json: boolean): AccountOutcome {
  // status.go:88-101: the JSON path prints and returns before the state is looked at.
  if (json) return { out: `${JSON.stringify(view, null, 2)}\n`, code: 0 }
  const state = view.state
  const name = nameOf(view.account)
  const alias = isRecord(view.device) && typeof view.device.alias === 'string' ? view.device.alias : undefined
  const platform = isRecord(view.device) && typeof view.device.platform === 'string' ? view.device.platform : undefined
  const service = typeof view.service === 'string' ? view.service : undefined
  const message = isRecord(view.lastError) && typeof view.lastError.message === 'string' ? view.lastError.message : undefined
  const self = (): string => [
    `Signed in as ${name ?? 'an account'}.\n`,
    service === undefined ? '' : `Service: ${service}\n`,
    alias === undefined ? '' : `This server: ${alias}${platform === undefined ? '' : ` (${platform})`}\n`,
    syncLines(view.plugins),
    keyLines(view.missingKeys),
  ].join('')
  if (state === 'signed-in' || state === 'device-registered') return { out: self(), code: 0 }
  if (state === 'error') {
    const lines = message === undefined ? '' : health(message)
    if (name !== undefined) return { out: `${self()}${lines === '' ? '' : `\n${lines}`}`, code: 0 }
    return { out: `${lines === '' ? '' : `${lines}\n`}Logged out.\n`, code: 1 }
  }
  // signed-out, or signing-in, which tailscale also calls logged out (status.go:262-271). A reason the server was signed out comes first, as a health line.
  const url = isRecord(view.signin) && typeof view.signin.url === 'string' ? view.signin.url : undefined
  const revoked = isRecord(view.lastError) && view.lastError.code === 'revoked'
  const why = state === 'signed-out' && revoked && message !== undefined ? `${health(message)}\n` : ''
  return { out: `${why}Logged out.${url === undefined ? '' : `\nLog in at: ${url}`}\n`, code: 1 }
}
