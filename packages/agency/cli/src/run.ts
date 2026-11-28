// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/cli/src/cli.ts
// Changed: Schema-driven runCli over @agency/rpc: globals (--json/--socket/--profile/--help/--version), commands.schema discovery, findCommand + argvToParams, client.call or client.subscribe, render output, exit codes 2/3/5/6/13; a worker's hello from its terminal (workerHello), no verb table, no spawn. A streaming command keeps its subscription open and prints each notification as a JSON line until the server closes it or the reader goes away (the stream handler and the reader watch of packages/cli/src/cli.ts relay: the answer, then each item, then the race of the connection closing against the reader leaving). A --socket or --profile that ends the line without its value is a usage error, not the default socket.
import { fstatSync } from 'node:fs'
import { controlSocketPath, ControlClient, ControlError, type Env, exitCode, workerHello } from '@agency/rpc'
import type { CommandDescriptor } from '@agency/commands'
import { findCommand, argvToParams, UsageError } from './args.ts'
import { render } from './render.ts'

/** Everything a command touches outside the core, so a spec can run the CLI in-process. */
export interface CliIo {
  readonly env: Env
  readonly cwd: string
  out(text: string): void
  err(text: string): void
  /**
   * Calls `onGone` once whoever reads `out` has gone away, and returns the disposer: a streaming command then ends with
   * exit 0. Without it a stream runs until the server ends it.
   */
  watchReader?(onGone: () => void): () => void
}

/**
 * The reader of this process's stdout has gone away: stdin, when it is a pipe or a socket, reached its end (a program that
 * spawned the CLI closes it to stop a stream; a terminal or /dev/null never ends), or stdout broke. Ctrl-C keeps its
 * default and ends the process.
 * @returns the disposer.
 */
export function watchProcessReader(onGone: () => void): () => void {
  let called = false
  const gone = () => {
    if (!called) {
      called = true
      onGone()
    }
  }
  process.stdout.on('error', gone)
  let piped = false
  try {
    const stat = fstatSync(0)
    piped = stat.isFIFO() || stat.isSocket()
  } catch {
    piped = false
  }
  if (piped) {
    process.stdin.on('end', gone)
    process.stdin.on('close', gone)
    process.stdin.resume()
  }
  return () => {
    process.stdout.off('error', gone)
    if (piped) {
      process.stdin.off('end', gone)
      process.stdin.off('close', gone)
      process.stdin.destroy()
    }
  }
}

/** The process's own streams and environment. */
export function processIo(): CliIo {
  return {
    env: process.env,
    cwd: process.cwd(),
    out: text => { process.stdout.write(text) },
    err: text => { process.stderr.write(text) },
    watchReader: watchProcessReader,
  }
}

/** What `runCli` prints: the binary name and its version. */
export interface RunCliOptions {
  binName: string
  version: string
}

export interface Globals {
  json: boolean
  socket: string | undefined
  profile: string
  help: boolean
  version: boolean
  /** What is left: the verb and its arguments. */
  rest: string[]
  /** The `--json`, `--socket` and `--profile` tokens as written, for a caller that hands them on to its own option parser. */
  globals: string[]
  /** `--socket` or `--profile` when it ended the line without its value: a usage error, never the default. */
  missing?: '--socket' | '--profile'
}

/**
 * Pull the global flags out of anywhere in `argv` before a `--`; the rest is the verb and its arguments, with the `--` and
 * every word after it as written. The one splitter of the agency program.
 */
export function splitGlobals(argv: readonly string[]): Globals {
  let json = false
  let socket: string | undefined
  let profile = 'floor'
  let help = false
  let version = false
  let missing: Globals['missing']
  const rest: string[] = [], globals: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--') { rest.push(...argv.slice(i)); break }
    if (arg === '--json') { json = true; globals.push(arg); continue }
    if (arg === '--help' || arg === '-h') { help = true; continue }
    if (arg === '--version' || arg === '-V') { version = true; continue }
    if (arg === '--socket' || arg === '--profile') {
      const value = argv[++i]
      globals.push(arg, ...value === undefined ? [] : [value])
      if (value === undefined) missing = arg
      else if (arg === '--socket') socket = value
      else profile = value
      continue
    }
    if (arg.startsWith('--socket=')) { socket = arg.slice('--socket='.length); globals.push(arg); continue }
    if (arg.startsWith('--profile=')) { profile = arg.slice('--profile='.length); globals.push(arg); continue }
    rest.push(arg)
  }
  return { json, socket, profile, help, version, rest, globals, ...missing ? { missing } : {} }
}

function helpText(binName: string, commands: readonly CommandDescriptor[]): string {
  const lines = [
    `Usage: ${binName} [--json] [--socket <path>] [--profile <name>] <command> [...args]`,
    '',
    'Globals:',
    '  --json        Print the core\'s answer as JSON.',
    '  --socket <path>  Path to the core control socket (default: $AGENCY_FLOOR_SOCKET, else the floor profile socket).',
    '  --profile <name>  Profile whose socket to use (default: floor).',
    '  --help / -h   Print this help.',
    '  --version / -V  Print version and exit.',
    '',
    'Commands:',
  ]
  for (const command of commands) {
    lines.push(`  ${command.name}    ${command.summary}`)
  }
  return lines.join('\n') + '\n'
}

/**
 * A streaming command: its answer, then each notification as one JSON line, until the connection closes (an error, exit 5:
 * run it again) or the reader goes away (exit 0). Items that come in the same read as the answer wait until it is printed.
 */
async function watch(client: ControlClient, name: string, params: Record<string, unknown>, io: CliIo, json: boolean): Promise<number> {
  let started = false
  const early: unknown[] = []
  const line = (item: unknown) => { io.out(`${JSON.stringify(item)}\n`) }
  const stream = await client.subscribe(name, params, item => { if (started) line(item); else early.push(item) })
  let stopWatching: (() => void) | undefined
  try {
    io.out(`${render(stream.result, { json })}\n`)
    started = true
    for (const item of early.splice(0)) line(item)
    const left = new Promise<undefined>(resolve => { stopWatching = io.watchReader?.(() => { resolve(undefined) }) })
    const closed = await Promise.race([client.closed, left])
    if (closed === undefined) return 0
    throw new ControlError('unavailable', `the ${name} stream closed: ${closed}`, { hint: 'run it again: a new stream starts from now' })
  } finally {
    stopWatching?.()
    stream.close()
  }
}

/** Run one command line against a core reached over its control socket. Returns an exit code. */
export async function runCli(argv: readonly string[], io: CliIo, options: RunCliOptions): Promise<number> {
  const { json, socket, profile, help, version, rest, missing } = splitGlobals(argv)
  if (version) {
    io.out(`${options.binName} ${options.version}\n`)
    return 0
  }
  if (missing) {
    io.err(`${options.binName}: ${missing} takes a value\n`)
    return exitCode('usage')
  }
  let socketPath: string
  try {
    socketPath = socket === undefined || socket === '' ? controlSocketPath({ profile, env: io.env }) : socket
  } catch (error) {
    // No place for the socket (neither $AGENCY_FLOOR_SOCKET nor $XDG_RUNTIME_DIR), or a profile name it refuses.
    io.err(`${options.binName}: ${error instanceof Error ? error.message : String(error)}\n`)
    return exitCode('usage')
  }
  let client: ControlClient | undefined
  let commands: CommandDescriptor[] = []
  let refused: ControlError | undefined
  try {
    client = await ControlClient.connect(socketPath)
    // Inside a worker's terminal the socket it was handed is the worker-only one, which takes no connection that does not say
    // which worker it is first.
    const hello = await workerHello(io.env)
    if (hello !== undefined) await client.call('hello', hello)
    const schema = await client.call<{ version: number; commands: CommandDescriptor[] }>('commands.schema', {})
    commands = schema.commands
  } catch (error) {
    client?.close()
    client = undefined
    refused = error instanceof ControlError ? error : new ControlError('unavailable', `cannot reach the core at ${socketPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (help || rest.length === 0) {
    io.out(helpText(options.binName, commands))
    if (client === undefined) io.out(`core is not running at ${socketPath}\n`)
    client?.close()
    return 0
  }
  if (client === undefined) {
    // A core that refused this caller is running: say what it said.
    if (refused !== undefined && refused.kind !== 'unavailable') {
      io.err(`${refused.kind}: ${refused.message}\n`)
      return exitCode(refused.kind)
    }
    io.err(`core is not running at ${socketPath}\n`)
    return exitCode('unavailable')
  }
  try {
    const head = rest[0] === undefined ? [] : rest[0]!.split('.')
    const words = [...head, ...rest.slice(1)]
    const found = findCommand(commands, words)
    if (!found) {
      io.err(`${options.binName}: no command ${rest.slice(0, 2).join(' ')}\n${helpText(options.binName, commands)}`)
      return exitCode('usage')
    }
    const { descriptor } = found
    const consumedTokens = head.length === 0 || found.used <= head.length ? 1 : found.used - head.length + 1
    let params: Record<string, unknown>
    try {
      params = argvToParams(descriptor, rest.slice(consumedTokens))
    } catch (error) {
      if (error instanceof UsageError) {
        io.err(`${descriptor.name}: ${error.message}\n`)
        return exitCode('usage')
      }
      throw error
    }
    if (descriptor.stream) return await watch(client, descriptor.name, params, io, json)
    const result = await client.call(descriptor.name, params)
    io.out(`${render(result, { json })}\n`)
    return 0
  } catch (error) {
    const control = error instanceof ControlError ? error : new ControlError('internal', error instanceof Error ? error.message : String(error))
    io.err(`${control.kind}: ${control.message}\n`)
    return exitCode(control.kind)
  } finally {
    client!.close()
  }
}
