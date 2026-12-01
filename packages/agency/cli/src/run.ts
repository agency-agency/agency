// Donors: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/src/run.ts (CliIo and processIo, the flow of runCli: path, connect, commands.schema, findCommand, argvToParams, call, render, an error to stderr with an exit code; the help text, the `no command` and usage-error lines; the global flags --json, --socket and --profile pulled from anywhere before a `--`); deepseek-ai/deepseek-harness@841f76d3 packages/sdk/protocol/src/transport.ts (`JsonRpcLineTransport` over the connected socket: `request`, `onNotification`) and packages/experimental/cua-macos/src/shared-native.ts:262 (ENOENT, ECONNREFUSED, ECONNRESET: no server) and packages/agency/rpc/src/env.ts (`checkSocketPath`, the length rule every socket path gets); tailscale v1.98.10 cmd/tailscale/cli/diag.go:47-63 (the sentence when the daemon is not running), cmd/tailscale/tailscale.go:22-24 (every error is printed to stderr and exits 1) and cmd/tailscale/cli/up.go:595-611, 738-750, 803-811 (the watch starts before the action, notices go to stderr as they arrive, the reply ends the call with exit 0, Ctrl-C cancels it and exits 1, no timeout).
// Changed: the three account verbs (`login`, `logout`, `status`) print as tailscale prints for them, through account.ts: their answers, their failures (the message alone), words after them that are not flags, and an interrupted `login`; DSH's transport replaces the prototype's ControlClient; no hello, worker, timeouts, `stream` flag, `watch()` (reply first, then items until the connection closes), `--version`, `plugin new` or per-kind exit codes: every error exits 1, and one the core answered is printed `<bin>: <message>` (the wire carries no kind); the help names no floor or version; the core is never started; with no core the sentence is tailscale's with the name changed and no systemd hint; a reply that carries an `application` other than `applied` (a plugin manager's ChangeResult, or the `result` of an update) exits 1, since the change it asked for did not take effect, and is said in words on stderr, its error's `diagnostic` (else its code), as Orca prints `approval_required` (src/shared/plugins/approval/plugin-cli-approval.ts) and keeps the answer itself for `--json`; text from the core printed as words has its control characters written out; `<command> --help` prints that command's arguments and flags, as `tailscale <command> --help` does; a notification a handler sends is printed to stderr as it arrives; an abort of `io.signal` (Ctrl-C) closes the connection, which aborts the handler's signal, and exits 1; there is no default profile of its own: the launcher gives `defaultProfile`; a `--socket` path gets the same length check as every other; a dotted word must be a command name to its end; a core that ends the connection during a call is one sentence of the client's own, not the transport's; a connect error that does not mean "no core" is printed after the program name, as every other error is; ENOTSOCK, which macOS answers where Linux answers ECONNREFUSED for a file that is not a socket, also means no core; the usage line puts the command first, because the launcher hands a line to the client only when its first word is not a flag.
import { createConnection, type Socket } from 'node:net'
import type { CommandDescriptor } from '@agency-agency/commands'
import { checkSocketPath, controlSocketPath } from '@agency-agency/rpc'
import { JsonRpcLineTransport } from '@agency-agency/sdk-protocol'
import { findCommand, argvToParams, UsageError } from './args.ts'
import { ACCOUNT_VERBS, accountFailure, accountInterrupt, accountOutcome, accountUsage, loginNotice } from './account.ts'
import { isRecord, render } from './render.ts'

/** Everything a command touches outside the core, so a spec can run the client in-process. */
export interface CliIo {
  readonly env: Readonly<Record<string, string | undefined>>
  out(text: string): void
  err(text: string): void
  /** Aborted when the person interrupts (Ctrl-C): the call is abandoned, its connection closed, and the exit code is 1. */
  readonly signal?: AbortSignal
}

/** What `runCli` is told by the program that calls it. */
export interface RunCliOptions {
  /** The program's name in messages and the usage line; default `agency`. */
  binName?: string
  /** The profile whose socket is used when neither `--profile`, `--socket` nor `$AGENCY_CORE_SOCKET` names one. */
  defaultProfile?: string
}

/** The process's own streams and environment, and Ctrl-C as the abort signal. */
export function processIo(): CliIo {
  const abort = new AbortController()
  process.once('SIGINT', () => { abort.abort() })
  return {
    env: process.env,
    out: text => { process.stdout.write(text) },
    err: text => { process.stderr.write(text) },
    signal: abort.signal,
  }
}

export interface Globals {
  json: boolean
  socket: string | undefined
  profile: string | undefined
  help: boolean
  /** What is left: the verb and its arguments. */
  rest: string[]
  /** `--socket` or `--profile` when it ended the line without its value. */
  missing?: '--socket' | '--profile'
}

/**
 * Pull the global flags out of anywhere in `argv` before a `--`; the rest is the verb and its arguments, with the `--` and
 * every word after it as written.
 */
export function splitGlobals(argv: readonly string[]): Globals {
  let json = false
  let socket: string | undefined
  let profile: string | undefined
  let help = false
  let missing: Globals['missing']
  const rest: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--') { rest.push(...argv.slice(i)); break }
    if (arg === '--json') { json = true; continue }
    if (arg === '--help' || arg === '-h') { help = true; continue }
    if (arg === '--socket' || arg === '--profile') {
      const value = argv[++i]
      if (value === undefined) missing = arg
      else if (arg === '--socket') socket = value
      else profile = value
      continue
    }
    if (arg.startsWith('--socket=')) { socket = arg.slice('--socket='.length); continue }
    if (arg.startsWith('--profile=')) { profile = arg.slice('--profile='.length); continue }
    rest.push(arg)
  }
  return { json, socket, profile, help, rest, ...missing ? { missing } : {} }
}

/** What is printed when the core ends the connection during a call (the transport's error is "JSON-RPC input closed"). */
export const CORE_WENT_AWAY = 'the agency core stopped before it answered'

/** What the client prints when nothing listens on the socket: tailscale's sentence for a daemon that is not running. */
export const NOT_RUNNING = "failed to connect to local agency core; it doesn't appear to be running"

/**
 * The errors that mean "no core" (DSH cua-macos `shared-native.ts:262`, less the ones that only happen after a connect), and
 * ENOTSOCK, which macOS answers where Linux answers ECONNREFUSED when the file at the path is not a socket.
 */
const NO_CORE = new Set(['ENOENT', 'ECONNREFUSED', 'ENOTSOCK'])

function connect(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path)
    socket.once('connect', () => {
      socket.on('error', () => {})
      resolve(socket)
    })
    socket.once('error', reject)
  })
}

/**
 * Text from the core, written out so it cannot act on the terminal: every control or format character but the newline and the
 * tab (an escape sequence, a bidi override, a line separator) becomes its `\uXXXX` form, as JSON writes it.
 */
export function terminalText(text: string): string {
  return text.replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, found => `\\u${found.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/**
 * What a person reads for a change that did not apply (a plugin manager's ChangeResult, or the `result` of an update): the
 * error's own words, `diagnostic`, which the store's refusals and its approval are written as lines for (Orca prints its
 * `approval_required` as such a message and keeps the data for `--json`); else the error's code after the target. Undefined
 * for an answer that applied or carries no error, which is printed as it is.
 */
export function refusalText(result: unknown): string | undefined {
  if (!didNotApply(result) || !isRecord(result)) return undefined
  const change = typeof result.step === 'string' && isRecord(result.result) ? result.result : result
  const error = change.error
  if (!isRecord(error)) return undefined
  if (typeof error.diagnostic === 'string' && error.diagnostic.trim() !== '') return error.diagnostic.trimEnd()
  if (typeof error.code !== 'string') return undefined
  return typeof change.target === 'string' && change.target !== '' ? `${change.target}: ${error.code}` : error.code
}

/** One command's help: its usage line with its arguments and flags, its summary, and what each takes. */
function commandHelp(binName: string, command: CommandDescriptor): string {
  const params = Object.entries(command.params ?? {})
  const word = (name: string, spec: CommandDescriptor['params'][string]): string => {
    if (spec.positional === true) return `<${name}>${spec.many === true ? '...' : ''}`
    if (spec.type === 'boolean') return `--${name} / --no-${name}`
    return `--${name} <${spec.type === 'json' ? 'json' : spec.type === 'number' ? 'n' : 'value'}>${spec.many === true ? '...' : ''}`
  }
  const usage = params.map(([name, spec]) => spec.required === true ? word(name, spec) : `[${word(name, spec)}]`)
  const lines = [`Usage: ${binName} ${command.name}${usage.length === 0 ? '' : ` ${usage.join(' ')}`} [--json]`, '', command.summary]
  if (params.length > 0) {
    lines.push('', 'Arguments and flags:')
    for (const [name, spec] of params) lines.push(`  ${word(name, spec)}${spec.required === true ? ' (required)' : ''}    ${spec.description}`)
  }
  return lines.join('\n') + '\n'
}

function helpText(binName: string, commands: readonly CommandDescriptor[]): string {
  const lines = [
    `Usage: ${binName} <command> [...args] [--json] [--socket <path>] [--profile <name>]`,
    '',
    'Globals:',
    '  --json        Print the core\'s answer as JSON.',
    '  --socket <path>  Path to the core control socket (default: $AGENCY_CORE_SOCKET, else the profile socket).',
    '  --profile <name>  Profile whose socket to use.',
    '  --help / -h   Print this help; after a command, that command\'s arguments and flags.',
    '',
    'Commands:',
  ]
  for (const command of commands) {
    lines.push(`  ${command.name}    ${command.summary}`)
  }
  return lines.join('\n') + '\n'
}

/**
 * Whether an answer says the change did not take effect: an `application` other than `applied` (a plugin manager's
 * ChangeResult), or an update that did not end at `step: 'install'` with an applied `result`.
 */
export function didNotApply(result: unknown): boolean {
  if (!isRecord(result)) return false
  if (typeof result.application === 'string') return result.application !== 'applied'
  if (typeof result.step === 'string' && isRecord(result.result)) {
    return result.step !== 'install' || result.result.application !== 'applied'
  }
  return false
}

/**
 * Run one command line against the running core. Returns the exit code: 0, or 1 for every failure (as tailscale does).
 * The core is never started.
 */
export async function runCli(argv: readonly string[], io: CliIo, options: RunCliOptions = {}): Promise<number> {
  const binName = options.binName ?? 'agency'
  const { json, socket: socketFlag, profile, help, rest, missing } = splitGlobals(argv)
  if (missing !== undefined) {
    io.err(`${binName}: ${missing} takes a value\n`)
    return 1
  }
  let path: string
  try {
    path = socketFlag !== undefined && socketFlag !== '' ? checkSocketPath(socketFlag) : controlSocketPath({ ...profile ?? options.defaultProfile ? { profile: profile ?? options.defaultProfile } : {}, env: io.env })
  } catch (error) {
    io.err(`${binName}: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
  let socket: Socket
  try {
    socket = await connect(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    io.err(code !== undefined && NO_CORE.has(code) ? `${NOT_RUNNING}\n` : `${binName}: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
  const transport = new JsonRpcLineTransport(socket, socket)
  // `login` sends the address to open; it is printed as tailscale prints it (account.ts). Every other notification is printed as it came.
  let printedNotice = false
  let verb: string | undefined
  transport.onNotification((_method, params) => {
    const notice = verb === 'login' ? loginNotice(params) : null
    if (notice !== null) printedNotice = true
    io.err(notice ?? `${JSON.stringify(params)}\n`)
  })
  transport.start()
  try {
    const schema = await transport.request('commands.schema', {}, io.signal) as { commands: CommandDescriptor[] }
    const commands = schema.commands
    if (rest.length === 0) {
      io.out(helpText(binName, commands))
      return 0
    }
    const head = rest[0]!.split('.')
    const found = findCommand(commands, [...head, ...rest.slice(1)])
    if (help) {
      // `agency <command> --help` is that command's own help, as `tailscale <command> --help` is; anything else, the list.
      io.out(found !== undefined && found.used >= head.length ? commandHelp(binName, found.descriptor) : helpText(binName, commands))
      return 0
    }
    // A dotted word is a command name to its end: `tree.bogus` is not `tree`.
    if (found === undefined || found.used < head.length) {
      io.err(`${binName}: no command ${rest.slice(0, 2).join(' ')}\n${helpText(binName, commands)}`)
      return 1
    }
    const { descriptor } = found
    const consumed = head.length === 0 || found.used <= head.length ? 1 : found.used - head.length + 1
    const usage = ACCOUNT_VERBS.has(descriptor.name) ? accountUsage(binName, descriptor.name, rest.slice(consumed)) : undefined
    if (usage !== undefined) {
      io.err(usage)
      return 1
    }
    let params: Record<string, unknown>
    try {
      params = argvToParams(descriptor, rest.slice(consumed))
    } catch (error) {
      if (!(error instanceof UsageError)) throw error
      io.err(`${descriptor.name}: ${error.message}\n`)
      return 1
    }
    verb = descriptor.name
    const result = await transport.request(descriptor.name, params, io.signal)
    if (ACCOUNT_VERBS.has(descriptor.name)) {
      const outcome = accountOutcome(descriptor.name, result, printedNotice, json)
      if (outcome.out !== undefined) io.out(outcome.out)
      if (outcome.err !== undefined) io.err(outcome.err)
      return outcome.code
    }
    // A change that did not apply is said in words, on stderr as every failure is; `--json` prints the whole answer instead.
    const refused = json ? undefined : refusalText(result)
    if (refused !== undefined) {
      const text = terminalText(refused)
      io.err(`${text.startsWith(`${binName}: `) ? '' : `${binName}: `}${text}\n`)
      return 1
    }
    if (result !== undefined) io.out(`${render(result, { json })}\n`)
    return didNotApply(result) ? 1 : 0
  } catch (error) {
    const account = verb !== undefined && ACCOUNT_VERBS.has(verb)
    // An interrupt abandons the call; closing the connection (below) is what tells the handler. `login` prints what tailscale's does (account.ts).
    if (io.signal?.aborted === true) {
      const interrupt = account ? accountInterrupt(verb!) : undefined
      if (interrupt !== undefined) io.err(interrupt)
      return 1
    }
    const rawMessage = error instanceof Error ? error.message : String(error)
    // The transport's own words for a connection that ended before the reply are replaced by one plain sentence.
    const message = rawMessage === 'JSON-RPC input closed' ? CORE_WENT_AWAY : rawMessage
    // The prototype printed `<kind>: <message>`; DSH's transport carries the message only. An account verb's failure is printed alone, as tailscale prints an error.
    io.err(account ? accountFailure(message) : `${binName}: ${terminalText(message)}\n`)
    return 1
  } finally {
    transport.close()
    socket.destroy()
  }
}

/**
 * The client as the launcher calls it: the words after the program name, the process's own streams, the exit code back.
 * @param argv The command line without the program name.
 * @param options Program name and default profile.
 * @returns The exit code for `process.exitCode`.
 */
export function runClient(argv: readonly string[], options: RunCliOptions = {}): Promise<number> {
  return runCli(argv, processIo(), options)
}
