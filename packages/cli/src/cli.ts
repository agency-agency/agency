// The agency verbs (plan P2 F15, §2.7): each one is a call on the floor's control socket, printed as aligned text or, with
// `--json`, as the floor's answer. The CLI never changes hc itself: only `attach` runs hc, and only to attach.
//
// Identity. Inside a terminal the floor launched (`AGENCY_FLOOR_TOKEN_FILE` or its scrub-proof twin
// `AGENCY_FLOOR_LAUNCH_FILE` set, with `HC_TERMINAL_ID` or `AGENCY_WORKER`), every verb first says `hello` with that
// terminal and its launch token, so the floor, not the CLI, decides the role (a worker, or the brain). Anywhere else the
// CLI is the floor's person. `report` always says who it is, and outside a worker's terminal it refuses before it connects
// (exit 13).
//
// Exit codes follow hc (`@factory-floor/control` `EXIT_CODES`): usage 2, not_found 3, unavailable 5, invalid_params 6,
// blocked 9, conflict 10, forbidden 13, anything else 1.
import { spawnSync } from 'node:child_process'
import { fstatSync } from 'node:fs'
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import { ControlClient, ControlError, ENV, EXIT_CODES, controlSocketPath, exitCode, readToken, tokenFileOf, type Env } from '@factory-floor/control'

/** Everything a verb touches outside the floor, so a spec can run the CLI in-process. */
export interface CliIo {
  readonly env: Env
  readonly cwd: string
  out(text: string): void
  err(text: string): void
  /** Runs `command` in the foreground on this terminal and waits for it (`attach`). */
  run(command: string, args: readonly string[], env: Record<string, string>): RunResult
  /**
   * Calls `onGone` once whoever reads `out` has gone away (`relay --watch`): stdin, when it is a pipe or a socket, reached
   * its end, or stdout broke. Returns the disposer. Without it a stream runs until the floor ends it.
   */
  watchReader?(onGone: () => void): () => void
}

export interface RunResult { status: number | null; signal: NodeJS.Signals | null; error?: NodeJS.ErrnoException }

/** The process's own streams and environment. */
export function processIo(): CliIo {
  return {
    env: process.env,
    cwd: process.cwd(),
    out: text => { process.stdout.write(text) },
    err: text => { process.stderr.write(text) },
    run: (command, args, env) => {
      const result = spawnSync(command, [...args], { stdio: 'inherit', env })
      return { status: result.status, signal: result.signal, ...result.error ? { error: result.error as NodeJS.ErrnoException } : {} }
    },
    watchReader: onGone => {
      let called = false
      const gone = () => {
        if (!called) {
          called = true
          onGone()
        }
      }
      process.stdout.on('error', gone)
      // A reader that spawned the CLI (Imagine, over SSH) closes its stdin pipe to stop it; a terminal or /dev/null never ends.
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
    },
  }
}

/** A command line the CLI cannot run as given: exit 2, with the verb's usage. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

/** One option of a verb, as `node:util` `parseArgs` takes it, with its help text. */
export interface OptionSpec {
  type: 'string' | 'boolean'
  /** How the value reads in the usage line, e.g. `<reason>`. */
  value?: string
  multiple?: boolean
  help: string
}

export type Values = Record<string, string | boolean | (string | boolean)[] | undefined>

/** What a verb runs with. */
export interface VerbCall {
  readonly values: Values
  readonly positionals: readonly string[]
  readonly json: boolean
  readonly io: CliIo
  /** One call on the floor; the first one connects (and says hello when the CLI runs inside a worker's terminal). */
  call<T = unknown>(method: string, params?: unknown, options?: { timeoutMs?: number }): Promise<T>
  /**
   * Opens a stream: calls `method` and hands each of its notifications to `onItem`.
   * @returns the answer, and `ended`, which settles with the reason once the floor's connection closes.
   */
  stream<T = unknown>(method: string, params: unknown, onItem: (item: unknown) => void): Promise<{ result: T; ended: Promise<string> }>
  /** Prints the answer: as JSON with `--json`, else through `human`. */
  print(result: unknown, human: (result: never) => string): void
}

export interface Verb {
  /** The words after `agency`: `status`, `ticket close`. */
  readonly name: string
  /** The heading it is listed under in `agency --help`. */
  readonly group: string
  /** The positionals in the usage line: `<id> --reason <reason>`. */
  readonly synopsis: string
  readonly summary: string
  /** The control method it calls, for the docs. */
  readonly method?: string
  readonly options?: Readonly<Record<string, OptionSpec>>
  /** Least and most positionals. */
  readonly args: readonly [number, number]
  /** `worker`: the verb is a worker's and always says hello with its terminal. */
  readonly identity?: 'worker'
  /** Extra lines for the docs: what to know beyond the summary. */
  readonly notes?: readonly string[]
  run(call: VerbCall): Promise<number> | number
}

/** The options every verb takes. */
export const COMMON: Readonly<Record<string, OptionSpec>> = {
  json: { type: 'boolean', help: 'Print the floor\'s answer as JSON.' },
  socket: { type: 'string', value: '<path>', help: 'The control socket (default $AGENCY_FLOOR_SOCKET, else $XDG_RUNTIME_DIR/agency-floor/<profile>.sock).' },
  profile: { type: 'string', value: '<name>', help: 'The profile whose control socket to use (default floor).' },
  help: { type: 'boolean', help: 'Print this verb\'s usage.' },
}

/** The default time one call may take before it fails `uncertain` (ms). */
export const CALL_TIMEOUT_MS = 60_000

const pick = (env: Env, name: string): string | undefined => {
  const value = env[name]
  return value === undefined || value === '' ? undefined : value
}

/** Who the CLI says it is: a worker's terminal with its token, or nobody (the person). */
async function helloOf(io: CliIo, verb: Verb): Promise<{ terminal: string; token?: string } | undefined> {
  const terminal = pick(io.env, ENV.terminal) ?? pick(io.env, ENV.worker)
  const tokenFile = tokenFileOf(io.env)
  if (verb.identity === 'worker' && terminal === undefined) {
    throw new ControlError('forbidden', `agency ${verb.name} runs inside a worker's terminal: ${ENV.terminal} is not set`,
      { hint: 'a worker reports on the Ticket the floor launched it for; a person decides with agency eval and agency ticket' })
  }
  if (terminal === undefined || (tokenFile === undefined && verb.identity !== 'worker')) return undefined
  if (tokenFile === undefined) return { terminal }
  try {
    return { terminal, token: await readToken(tokenFile) }
  } catch (error) {
    throw new ControlError('forbidden', `cannot read the launch token ${ENV.tokenFile}=${tokenFile}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The floor's control connection, opened on the first call. */
class FloorLink {
  private client: Promise<ControlClient> | undefined
  constructor(private readonly socket: string, private readonly hello: () => Promise<{ terminal: string; token?: string } | undefined>) {}

  async call<T>(method: string, params: unknown, options: { timeoutMs?: number }): Promise<T> {
    this.client ??= this.open()
    return (await this.client).call<T>(method, params, options)
  }

  async stream<T>(method: string, params: unknown, onItem: (item: unknown) => void): Promise<{ result: T; ended: Promise<string> }> {
    this.client ??= this.open()
    const client = await this.client
    const { result } = await client.subscribe<T>(method, params, onItem)
    return { result, ended: client.closed }
  }

  private async open(): Promise<ControlClient> {
    const hello = await this.hello()
    const client = await ControlClient.connect(this.socket, { timeoutMs: CALL_TIMEOUT_MS })
    try {
      if (hello !== undefined) await client.call('hello', hello)
    } catch (error) {
      client.close()
      throw error
    }
    return client
  }

  close(): void {
    void this.client?.then(client => { client.close() }, () => {})
  }
}

/** The control socket the flags and the environment name. */
function socketOf(values: Values, env: Env): string {
  if (typeof values.socket === 'string' && values.socket !== '') return values.socket
  try {
    return controlSocketPath({ profile: typeof values.profile === 'string' ? values.profile : 'floor', env })
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
}

function parseConfig(verb: Verb): ParseArgsOptionsConfig {
  const config: ParseArgsOptionsConfig = {}
  for (const [name, spec] of Object.entries({ ...COMMON, ...verb.options })) {
    config[name] = { type: spec.type, ...spec.multiple ? { multiple: true } : {} }
  }
  return config
}

/** The leading `--json`, `--socket <p>`, `--profile <n>` before the verb, moved after it. */
function splitGlobals(argv: readonly string[]): { globals: string[]; rest: string[] } {
  const globals: string[] = []
  let i = 0
  for (; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--json' || arg.startsWith('--socket=') || arg.startsWith('--profile=')) globals.push(arg)
    else if ((arg === '--socket' || arg === '--profile') && argv[i + 1] !== undefined) globals.push(arg, argv[++i]!)
    else break
  }
  return { globals, rest: argv.slice(i) }
}

/** The verb `words` name: one word, or a group and its verb (`ticket close`). */
export function findVerb(verbs: readonly Verb[], words: readonly string[]): { verb: Verb; used: number } | undefined {
  const two = words.length >= 2 ? verbs.find(verb => verb.name === `${words[0]} ${words[1]}`) : undefined
  if (two) return { verb: two, used: 2 }
  const one = verbs.find(verb => verb.name === words[0])
  return one ? { verb: one, used: 1 } : undefined
}

export interface Usage {
  /** All verbs, for `agency --help` and an unknown verb. */
  all(): string
  /** One verb's usage. */
  verb(verb: Verb): string
}

function errorLine(prefix: string, error: ControlError, json: boolean): string {
  if (json) {
    return `${JSON.stringify({ error: { kind: error.kind, message: error.message, ...error.hint ? { hint: error.hint } : {},
      ...error.uncertain ? { uncertain: true } : {}, ...Object.keys(error.data).length ? { data: error.data } : {} } })}\n`
  }
  const lines = [`${prefix}: ${error.kind}: ${error.message}`]
  if (error.hint) lines.push(`  hint: ${error.hint}`)
  if (error.uncertain) lines.push('  no answer came: the floor may have carried it out, so check before repeating it')
  return `${lines.join('\n')}\n`
}

/**
 * Runs one verb.
 * @returns its exit code.
 */
export async function runVerbs(argv: readonly string[], io: CliIo, verbs: readonly Verb[], usage: Usage): Promise<number> {
  const { globals, rest } = splitGlobals(argv)
  const found = findVerb(verbs, rest)
  let json = globals.includes('--json')
  if (!found) {
    const words = rest.slice(0, 2).join(' ')
    io.err(`${rest.length ? `agency: no verb ${words}\n` : ''}${usage.all()}\n`)
    return EXIT_CODES.usage
  }
  const { verb } = found
  const prefix = `agency ${verb.name}`
  let link: FloorLink | undefined
  try {
    let parsed: { values: Values; positionals: string[] }
    try {
      parsed = parseArgs({ args: [...rest.slice(found.used), ...globals], options: parseConfig(verb), allowPositionals: true, strict: true })
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error))
    }
    if (parsed.values.help === true) {
      io.out(`${usage.verb(verb)}\n`)
      return 0
    }
    const [least, most] = verb.args
    if (parsed.positionals.length < least) throw new UsageError(`${verb.name} needs ${least === most ? least : `at least ${least}`} argument${least === 1 ? '' : 's'}`)
    if (parsed.positionals.length > most) throw new UsageError(`${verb.name} takes at most ${most} argument${most === 1 ? '' : 's'}`)
    const values = parsed.values
    json = values.json === true
    link = new FloorLink(socketOf(values, io.env), () => helloOf(io, verb))
    const opened = link
    const call: VerbCall = {
      values, positionals: parsed.positionals, json, io,
      call: (method, params, options = {}) => opened.call(method, params, options),
      stream: (method, params, onItem) => opened.stream(method, params, onItem),
      print: (result, human) => {
        if (json) io.out(`${JSON.stringify(result, null, 2)}\n`)
        else {
          const text = human(result as never)
          if (text !== '') io.out(text.endsWith('\n') ? text : `${text}\n`)
        }
      },
    }
    return await verb.run(call)
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${prefix}: ${error.message}\n${usage.verb(verb)}\n`)
      return EXIT_CODES.usage
    }
    const control = error instanceof ControlError ? error : new ControlError('internal', error instanceof Error ? error.message : String(error))
    io.err(errorLine(prefix, control, json))
    return exitCode(control.kind)
  } finally {
    link?.close()
  }
}

/** A positive whole number from a flag, or a usage error. */
export function count(values: Values, name: string): number | undefined {
  const raw = values[name]
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new UsageError(`--${name} takes a whole number of at least 1, not ${JSON.stringify(raw)}`)
  }
  return value
}

/** A string flag's value, if given. */
export function text(values: Values, name: string): string | undefined {
  const raw = values[name]
  return typeof raw === 'string' ? raw : undefined
}

/** A string flag that the verb cannot do without. */
export function required(values: Values, name: string): string {
  const raw = text(values, name)
  if (raw === undefined || raw.trim() === '') throw new UsageError(`--${name} is required`)
  return raw
}
