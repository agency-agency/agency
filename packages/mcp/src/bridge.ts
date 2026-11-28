// The stdio MCP bridge, `agency mcp`: a harness in a worker's terminal starts it as its `orchestrator` MCP server, and
// it carries the harness's tool calls to the floor's control socket. It says `hello` once per connection with the
// terminal it runs in and the launch token, so the floor, not the caller, decides which tool set it gets and which
// Ticket those tools act on. It follows the token file: when it holds a new token (a standing worker lent to a Ticket, or
// given back) the bridge connects again and says hello with that one. It holds no tool of its own beyond `whoami`, which a
// caller with no tools gets in their place and which explains why. When the floor goes away the bridge reconnects with backoff and
// tells the harness when its tool list changed; a call whose answer was lost is reported as possibly carried out, never
// repeated.

import { appendFileSync, unwatchFile, watchFile } from 'node:fs'

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'

import { ControlClient, ControlError, ENV, controlSocketPath, readToken, tokenFileOf, type Env } from '@agency/rpc'

export interface BridgeOptions {
  /** The floor's control socket. */
  socket: string
  /**
   * Who the bridge says it is: the hc terminal id it runs in (`HC_TERMINAL_ID`), else the worker name
   * (`AGENCY_WORKER`). Without either the floor sees a person, who has no tools.
   */
  terminal?: string
  /** The launch token file (`AGENCY_FLOOR_TOKEN_FILE`). */
  tokenFile?: string
  /**
   * How often the token file is looked at, ms. Default 1 s. The floor refuses a standing helper's hello and writes a new token
   * when it lends the terminal to a Ticket: the bridge says hello with it then, and the harness hears its tools changed
   * before it calls one.
   */
  tokenPollMs?: number
  /** This build's version, which the harness sees as the server's. */
  version: string
  /** Per tool call. Default 120 s: a reply or a workflow start may wait on the floor. */
  callTimeoutMs?: number
  /** Default 5 s. */
  connectTimeoutMs?: number
  /** The first and the longest wait between reconnects, ms. Default 1 s and 30 s. */
  retryMs?: readonly [number, number]
  /**
   * How often a refused `hello` is tried again. The floor records a launch's binding around the moment the harness
   * starts its MCP servers, so the first hello can come too early. Default 4.
   */
  helloRetries?: number
  /**
   * How long `close` waits for tool calls the floor is still answering before it lets the link go. Default 10 s: the
   * answer of a call in flight is the harness's, and a call that never answers must not hold the exit.
   */
  closeWaitMs?: number
  /** One line per change of the floor link (stderr under `agency mcp`). */
  log?(line: string): void
}

/** The tools of the caller as the floor's `tools.list` answers them. */
interface Listing { tools: Tool[]; none?: string }

/** Where the bridge stands with the floor. */
type Link =
  | { state: 'up'; client: ControlClient; hello: Record<string, unknown>; listing: Listing; token?: string }
  | { state: 'refused'; error: ControlError }
  | { state: 'down'; error: ControlError }

export const WHOAMI = 'whoami'

const WHOAMI_TOOL: Tool = {
  name: WHOAMI,
  description: 'Say who the floor takes this terminal to be, and why it has no orchestrator tools.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
}

/**
 * The floor's tools that only read, marked `readOnlyHint`; the rest change the floor's state. The floor's tool list carries
 * no annotations, so the names are kept here, and a floor spec checks that the floor still defines each of them.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(['orchestrator_read', 'orchestrator_workflow_status', 'orchestrator_workflow_trace'])

/** What a harness is told about this server when it connects. */
const INSTRUCTIONS = 'The floor\'s own tools for this worker. Each acts on your own Ticket and the floor decides which you hold: '
  + `call ${WHOAMI} to see who the floor takes this terminal to be and why a tool list is empty. A call that returns no answer `
  + 'may still have been carried out: read the current state with orchestrator_read before you repeat it.'

const asControlError = (error: unknown): ControlError =>
  error instanceof ControlError ? error : new ControlError('internal', error instanceof Error ? error.message : String(error))

const describe = (error: ControlError): string => `${error.kind}: ${error.message}${error.hint ? ` (${error.hint})` : ''}`

const text = (value: string, isError = false): CallToolResult =>
  ({ content: [{ type: 'text', text: value }], ...isError ? { isError: true } : {} })

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The floor's `tools.list` answer as MCP tools; anything malformed is dropped rather than shown to the harness. */
function listing(value: unknown): Listing {
  const answer = isRecord(value) ? value : {}
  const tools = (Array.isArray(answer.tools) ? answer.tools : []).flatMap((item): Tool[] => {
    if (!isRecord(item) || typeof item.name !== 'string' || !isRecord(item.inputSchema) || item.inputSchema.type !== 'object') return []
    return [{ name: item.name, ...typeof item.description === 'string' ? { description: item.description } : {},
      inputSchema: item.inputSchema as Tool['inputSchema'], ...READ_ONLY_TOOLS.has(item.name) ? { annotations: { readOnlyHint: true } } : {} }]
  })
  return { tools, ...typeof answer.none === 'string' ? { none: answer.none } : {} }
}

/** The floor's `tools.call` answer as an MCP result. */
function result(value: unknown): CallToolResult {
  if (isRecord(value) && Array.isArray(value.content)) return value as CallToolResult
  return text(JSON.stringify(value ?? null))
}

const sameTools = (a: readonly Tool[], b: readonly Tool[]): boolean => JSON.stringify(a) === JSON.stringify(b)

export class Bridge {
  readonly server: Server
  private link: Link
  private connecting: Promise<Link> | undefined
  /** The list the harness last received, kept while the floor is away so a restart does not take the tools from it. */
  private advertised: Tool[] | undefined
  private failures = 0
  private refusals = 0
  private timer: NodeJS.Timeout | undefined
  private closed = false
  /** Tool calls the floor has not answered yet, which `close` waits for. */
  private readonly inFlight = new Set<Promise<unknown>>()
  /** The token file changed on disk: take the link its token gives now. */
  private readonly tokenMoved = (): void => { void this.ensure() }

  constructor(private readonly options: BridgeOptions) {
    this.link = { state: 'down', error: new ControlError('unavailable', 'not connected to the floor yet') }
    this.server = new Server({ name: 'agency-orchestrator', version: options.version }, { capabilities: { tools: { listChanged: true } }, instructions: INSTRUCTIONS })
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: this.advertised = this.tools(await this.ensure()) }))
    this.server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
      this.track(this.call(request.params.name, request.params.arguments ?? {}, extra.signal)))
  }

  /** Serve MCP on `transport` and connect to the floor. */
  async start(transport: Transport): Promise<void> {
    await this.server.connect(transport)
    const { tokenFile, tokenPollMs } = this.options
    if (tokenFile !== undefined) watchFile(tokenFile, { interval: tokenPollMs ?? 1000, persistent: false }, this.tokenMoved)
    void this.ensure()
  }

  /**
   * Stop reconnecting, let the calls in flight finish (for at most `closeWaitMs`), then leave the floor and close the MCP
   * side. A call that arrives after this is refused as unsent.
   */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    if (this.options.tokenFile !== undefined) unwatchFile(this.options.tokenFile, this.tokenMoved)
    if (this.inFlight.size > 0) {
      let timer: NodeJS.Timeout | undefined
      const waited = new Promise<void>(resolve => { timer = setTimeout(resolve, this.options.closeWaitMs ?? 10_000) })
      await Promise.race([Promise.allSettled([...this.inFlight]), waited])
      clearTimeout(timer)
      // The SDK writes a handler's answer a few microtasks after the handler settles: let it go out before the transport closes.
      await new Promise(resolve => setImmediate(resolve))
    }
    if (this.link.state === 'up') this.link.client.close()
    await this.server.close()
  }

  private track<T>(call: Promise<T>): Promise<T> {
    this.inFlight.add(call)
    void call.finally(() => this.inFlight.delete(call)).catch(() => undefined)
    return call
  }

  /**
   * The current floor link, connecting when there is none. A link whose launch token file now holds another token is let go
   * first: the floor issues a standing worker's token again for each Ticket it lends the terminal to, and a hello is
   * the only time the floor reads who a bridge is, so a bridge that kept its link would call as the Ticket before. Each
   * call looks, so none goes out under the token before; the file's watch (`tokenMoved`) looks between calls.
   */
  private async ensure(): Promise<Link> {
    if (this.closed) return this.link
    const link = this.link
    if (link.state === 'up') {
      const reissued = await this.reissued(link)
      // Calls run in parallel: one that read the file while another let this link go takes the link that stands now.
      if (this.link !== link) return this.ensure()
      if (!reissued) return link
      this.link = { state: 'down', error: new ControlError('unavailable', 'the launch token was issued again') }
      link.client.close()
      this.options.log?.('the launch token was issued again: saying hello again')
    }
    this.connecting ??= this.connect().finally(() => { this.connecting = undefined })
    return this.connecting
  }

  /** Whether the launch token file holds another token than the one `link` said hello with; an unreadable file keeps the link. */
  private async reissued(link: Extract<Link, { state: 'up' }>): Promise<boolean> {
    const { tokenFile } = this.options
    if (tokenFile === undefined || link.token === undefined) return false
    try { return await readToken(tokenFile) !== link.token } catch { return false }
  }

  private async connect(): Promise<Link> {
    const { socket, terminal, tokenFile } = this.options
    let client: ControlClient
    try {
      client = await ControlClient.connect(socket, { connectTimeoutMs: this.options.connectTimeoutMs ?? 5000,
        timeoutMs: this.options.callTimeoutMs ?? 120_000 })
    } catch (error) {
      return this.settle({ state: 'down', error: asControlError(error) })
    }
    let token: string | undefined
    if (tokenFile !== undefined) {
      try {
        token = await readToken(tokenFile)
      } catch (error) {
        client.close()
        return this.settle({ state: 'refused', error: new ControlError('forbidden',
          `cannot read the launch token ${ENV.tokenFile}=${tokenFile}: ${error instanceof Error ? error.message : String(error)}`) })
      }
    }
    let hello: Record<string, unknown>
    try {
      const answer = await client.call('hello', { ...terminal !== undefined ? { terminal } : {}, ...token !== undefined ? { token } : {} })
      hello = isRecord(answer) ? answer : {}
    } catch (error) {
      client.close()
      const refused = asControlError(error)
      return this.settle(refused.kind === 'unavailable' ? { state: 'down', error: refused } : { state: 'refused', error: refused })
    }
    let tools: Listing
    try {
      tools = listing(await client.call('tools.list'))
    } catch (error) {
      const refused = asControlError(error)
      if (refused.kind === 'unavailable') {
        client.close()
        return this.settle({ state: 'down', error: refused })
      }
      // The floor knows the caller and gives it no tools, such as a person.
      tools = { tools: [], none: describe(refused) }
    }
    void client.closed.then(why => { this.lost(client, why) })
    return this.settle({ state: 'up', client, hello, listing: tools, ...token !== undefined ? { token } : {} })
  }

  /** Record `link`, plan the next attempt when it is not up, and tell the harness when its tools changed. */
  private settle(link: Link): Link {
    if (this.closed) {
      if (link.state === 'up') link.client.close()
      return this.link
    }
    const before = this.link
    this.link = link
    if (link.state === 'up') {
      this.failures = 0
      this.refusals = 0
      this.options.log?.(`connected to ${this.options.socket} as ${String(link.hello.role ?? 'unknown')}: ${link.listing.tools.length} tools`)
      // A harness that has listed before hears that its tools changed and lists again.
      if (this.advertised && !sameTools(this.advertised, this.tools(link))) {
        this.server.sendToolListChanged().catch(() => { /* the harness has gone: nothing to tell */ })
      }
      return link
    }
    if (before.state === 'up' || before.state !== link.state || describe(before.error) !== describe(link.error)) {
      this.options.log?.(`floor ${link.state}: ${describe(link.error)}`)
    }
    if (link.state === 'refused' && this.refusals++ >= (this.options.helloRetries ?? 4)) return link
    const [first, longest] = this.options.retryMs ?? [1000, 30_000]
    const wait = Math.min(longest, first * 2 ** Math.min(this.failures++, 16))
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.ensure() }, wait)
    this.timer.unref()
    return link
  }

  /** The connection of the current link closed: the floor went away. */
  private lost(client: ControlClient, why: string): void {
    if (this.closed || this.link.state !== 'up' || this.link.client !== client) return
    this.settle({ state: 'down', error: new ControlError('unavailable', why) })
  }

  /** What the harness is shown: the caller's tools, those it was shown while the floor is away, or `whoami`. */
  private tools(link: Link): Tool[] {
    if (link.state === 'up') return link.listing.tools.length ? link.listing.tools : [WHOAMI_TOOL]
    return link.state === 'down' && this.advertised ? this.advertised : [WHOAMI_TOOL]
  }

  private async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
    const link = await this.ensure()
    if (this.closed) return text('The bridge is closing. Nothing was sent.', true)
    if (name === WHOAMI) return this.whoami(link)
    if (link.state !== 'up') {
      return text(link.state === 'down' ? this.unsent(link.error)
        : `The floor refused this terminal (${describe(link.error)}); it has no orchestrator tools.`, true)
    }
    try {
      return result(await link.client.call('tools.call', { name, arguments: args },
        { timeoutMs: this.options.callTimeoutMs ?? 120_000, signal }))
    } catch (error) {
      const failed = asControlError(error)
      if (failed.uncertain) {
        return text(`No answer from the floor about ${name} (${failed.message}): it may have carried it out. `
          + 'Read the current state with orchestrator_read before calling it again.', true)
      }
      // The connection had closed before the call was written, and the bridge had not seen it go yet: it has since let that
      // link go. An `unavailable` the floor answered comes over a link that is still the current one, and keeps its words.
      if (failed.kind === 'unavailable' && this.link !== link) return text(this.unsent(failed), true)
      return text(`The floor refused ${name}: ${describe(failed)}`, true)
    }
  }

  private unsent(error: ControlError): string {
    return `The floor is unavailable at ${this.options.socket} (${describe(error)}). Nothing was sent; the bridge reconnects, try again shortly.`
  }

  private whoami(link: Link): CallToolResult {
    if (link.state === 'up') {
      return text(JSON.stringify({ ...link.hello, tools: link.listing.tools.map(item => item.name),
        ...link.listing.none ? { none: link.listing.none } : {} }))
    }
    if (link.state === 'refused') return text(`The floor does not know this terminal: ${describe(link.error)}`, true)
    return text(`The floor is unavailable at ${this.options.socket}: ${describe(link.error)}`, true)
  }
}

export const MCP_USAGE = 'usage: agency mcp [--profile <name>] [--socket <path>]'

/**
 * A file the bridge also appends its link lines to, when set. A harness keeps a stdio server's stderr to itself: Claude
 * Code 2.1.331 writes none of it to its MCP log or its `--debug-file` (measured, F21), so this is how a person or a test
 * reads which caller the floor took the bridge for.
 */
export const MCP_LOG_ENV = 'AGENCY_MCP_LOG'

/**
 * `agency mcp`: the bridge on stdio until the harness closes stdin. The socket is `--socket`, else `$AGENCY_FLOOR_SOCKET`,
 * else the profile's default under `$XDG_RUNTIME_DIR` (profile `floor` unless `--profile` names one).
 */
export async function runBridge(argv: readonly string[], options: { version: string; env?: Env }): Promise<number> {
  const env = options.env ?? process.env
  let profile = 'floor'
  let socket: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i], value = argv[i + 1]
    if ((flag === '--profile' || flag === '--socket') && value !== undefined) {
      if (flag === '--profile') profile = value
      else socket = value
      i++
    } else {
      process.stderr.write(`${MCP_USAGE}\n`)
      return 2
    }
  }
  try {
    socket ??= controlSocketPath({ profile, env })
  } catch (error) {
    process.stderr.write(`agency mcp: ${error instanceof Error ? error.message : String(error)}\n`)
    return 2
  }
  const pick = (name: string) => { const value = env[name]; return value === undefined || value === '' ? undefined : value }
  const terminal = pick(ENV.terminal) ?? pick(ENV.worker)
  const tokenFile = tokenFileOf(env)
  const logFile = pick(MCP_LOG_ENV)
  const log = (line: string) => {
    process.stderr.write(`agency mcp: ${line}\n`)
    if (logFile === undefined) return
    try {
      appendFileSync(logFile, `${new Date().toISOString()} agency mcp: ${line}\n`, { mode: 0o600 })
    } catch { /* the log file is a convenience: the bridge works on without it */ }
  }
  const bridge = new Bridge({ socket, version: options.version, ...terminal ? { terminal } : {}, ...tokenFile ? { tokenFile } : {}, log })
  const done = new Promise<number>(resolve => {
    const stop = () => { void bridge.close().then(() => { resolve(0) }) }
    process.stdin.once('end', stop)
    process.stdin.once('close', stop)
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
  })
  await bridge.start(new StdioServerTransport())
  return done
}
