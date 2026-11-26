// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/cli/src/cli.ts
// Changed: Schema-driven runCli over @agency/rpc: globals (--json/--socket/--profile/--help/--version), commands.schema discovery, findCommand + argvToParams, client.call or client.subscribe, render output, exit codes 2/3/5/6/13; no verb table, no hello, no spawn.
import { coreSocketPath, ControlClient, ControlError, type Env, exitCode } from '@agency/rpc'
import type { CommandDescriptor } from '@agency/commands'
import { findCommand, argvToParams, UsageError } from './args.ts'
import { render } from './render.ts'

/** Everything a command touches outside the core, so a spec can run the CLI in-process. */
export interface CliIo {
  readonly env: Env
  readonly cwd: string
  out(text: string): void
  err(text: string): void
}

/** The process's own streams and environment. */
export function processIo(): CliIo {
  return {
    env: process.env,
    cwd: process.cwd(),
    out: text => { process.stdout.write(text) },
    err: text => { process.stderr.write(text) },
  }
}

/** What `runCli` prints: the binary name and its version. */
export interface RunCliOptions {
  binName: string
  version: string
}

interface Globals {
  json: boolean
  socket: string | undefined
  profile: string
  help: boolean
  version: boolean
  rest: string[]
}

/** Pull the global flags out of anywhere in `argv`; the rest is the verb and its arguments. */
function splitGlobals(argv: readonly string[]): Globals {
  let json = false
  let socket: string | undefined
  let profile = 'core'
  let help = false
  let version = false
  const rest: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--json') { json = true; continue }
    if (arg === '--help' || arg === '-h') { help = true; continue }
    if (arg === '--version' || arg === '-V') { version = true; continue }
    if (arg === '--socket') { socket = argv[++i]; continue }
    if (arg.startsWith('--socket=')) { socket = arg.slice('--socket='.length); continue }
    if (arg === '--profile') { profile = argv[++i]!; continue }
    if (arg.startsWith('--profile=')) { profile = arg.slice('--profile='.length); continue }
    rest.push(arg)
  }
  return { json, socket, profile, help, version, rest }
}

function helpText(binName: string, commands: readonly CommandDescriptor[]): string {
  const lines = [
    `Usage: ${binName} [--json] [--socket <path>] [--profile <name>] <command> [...args]`,
    '',
    'Globals:',
    '  --json        Print the core\'s answer as JSON.',
    '  --socket <path>  Path to the core control socket (default: the core profile socket).',
    '  --profile <name>  Profile whose socket to use (default: core).',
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

/** Run one command line against a core reached over its control socket. Returns an exit code. */
export async function runCli(argv: readonly string[], io: CliIo, options: RunCliOptions): Promise<number> {
  const { json, socket, profile, help, version, rest } = splitGlobals(argv)
  if (version) {
    io.out(`${options.binName} ${options.version}\n`)
    return 0
  }
  const socketPath = socket === undefined || socket === '' ? coreSocketPath({ profile, env: io.env }) : socket
  let client: ControlClient | undefined
  let commands: CommandDescriptor[] = []
  try {
    client = await ControlClient.connect(socketPath)
    const schema = await client.call<{ version: number; commands: CommandDescriptor[] }>('commands.schema', {})
    commands = schema.commands
  } catch (error) {
    client?.close()
    client = undefined
    if (!(error instanceof ControlError)) {
      error = new ControlError('unavailable', `cannot reach the core at ${socketPath}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (help || rest.length === 0) {
    io.out(helpText(options.binName, commands))
    if (client === undefined) io.out(`core is not running at ${socketPath}\n`)
    client?.close()
    return 0
  }
  if (client === undefined) {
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
    let result: unknown
    if (descriptor.stream) {
      const stream = await client.subscribe(descriptor.name, params, () => {})
      result = stream.result
      stream.close()
    } else {
      result = await client.call(descriptor.name, params)
    }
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
