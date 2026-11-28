/**
 * The `hc` Cordis service (plan P2 F11, §3): the floor's one connection to herdr-core. It provides
 * - `port`, the HcPort the domain code uses (adapter.ts), and `portAs(caller)` for another hc caller;
 * - `connection`, the HcConnection itself, and `call(method, params, opts)` for any hc method;
 * - `subscribe(handlers)`, a consumer of the one shared event stream (shaped as the chat track's HcLike.subscribe);
 * - `state`, `terminals()` and `terminal(address)`: what the stream says now;
 * - the Cordis events `hc/event`, `hc/created`, `hc/status`, `hc/turn`, `hc/finished`, `hc/removed`, `hc/missed` and
 *   `hc/connection` (feed.ts says when each is told), and the eight named after the rest of hc's event types
 *   (`hc/lost`, `hc/restarted`, `hc/keep`, `hc/title`, `hc/labels`, `hc/size`, `hc/foreground`, `hc/doc`;
 *   facets/stream.ts HC_NAMED_EVENTS), each told right after the `hc/event` that carries it (on a private 0.1.22
 *   core the shared stream, which names no documents, still carries `doc` events: facets.rt.spec.ts);
 * - the facets (facets/*.ts), named typed methods for the rest of hc's schema, each over the same connection, gate
 *   and caller as `port`: `launch`, `input`, `keep`, `put`, `waits`, `exec`, `worktrees` (git checkouts over `exec`), `files`, `docs`, `machines`, `server`,
 *   `attach`, `stream`, and `program` (program.ts, over `port`). A stream, a doc watch and an attachment end with the
 *   plugin that opened them, as a `subscribe` does.
 * It never starts a core. With none, it stays active with `state.connected` false and follows the core once one is
 * up (the declared hc-core.service): a holder the floor cannot reach is not a failure of the floor.
 * A row names it `@factory-floor/hc/service` (this module default-exports the Service class and nothing else).
 * @module @factory-floor/hc/service
 */

import { basename } from 'node:path'
import { type Context, Service } from '@deepseek-ai/cordis'
import {
  type CallOptions,
  coreSocket,
  HcConnection,
  HcError,
  type HcMethod,
  type HcMethods,
  socketPathProblem,
  socketTransport,
  spawnTransport,
} from '@factory-floor/hc-client'
import Schema from '@deepseek-ai/schemastery'
import { createHcPort } from './adapter.ts'
import { type HcConnectionState, HcFeed, type HcFeedHandlers, type HcSnapshot } from './feed.ts'
import type { HcEvent, HcEventData, HcPort, HcStreamItem, HcSubscription, HcTerminal } from './port.ts'
import { createHcAttach, type HcAttach, type HcAttachHandlers, type HcAttachment, type HcAttachOptions } from './facets/attach.ts'
import type { FacetOptions } from './facets/call.ts'
import { createHcDocs, type HcDocs } from './facets/docs.ts'
import { createHcExec, type HcExec, type HcExecRequest, type HcExecResult } from './facets/exec.ts'
import { createHcFiles, type HcFiles } from './facets/files.ts'
import { createHcMachines, createHcServer, type HcMachines, type HcServer } from './facets/fleet.ts'
import { createHcInput, type HcInput } from './facets/input.ts'
import { createHcLaunch, type HcLaunch, type HcLaunchRequest, type HcLaunchResult } from './facets/launch.ts'
import { createHcLifecycle, type HcLifecycle, type HcPutResult } from './facets/lifecycle.ts'
import { createHcStream, HC_NAMED_EVENTS, type HcExtraEvents, type HcFullSubscribeFilter, type HcStream } from './facets/stream.ts'
import { createHcWaits, type HcWaits } from './facets/wait.ts'
import { createHcWorktrees, type HcWorktrees } from './facets/worktree.ts'
import { type ProgramOutcome, type ProgramSpec, runProgram } from './program.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    hc: HcService
  }
  // `hc/lost`, `hc/restarted`, `hc/keep`, `hc/title`, `hc/labels`, `hc/size`, `hc/foreground`, `hc/doc`
  interface Events extends HcExtraEvents {
    /**
     * Every event of the shared stream after a snapshot, in order, with the terminal as it is after it (as it was, for
     * `removed`).
     * @mode emit
     */
    'hc/event'(event: HcEvent, terminal: HcTerminal | undefined): void
    /** @mode emit */
    'hc/created'(terminal: HcTerminal): void
    /** A program's OSC 7501 report replaced its status and records. @mode emit */
    'hc/status'(terminal: HcTerminal, data: HcEventData['status']): void
    /** A turn ended: `data.state` is the word it ended on (null when the status cleared or the program exited). @mode emit */
    'hc/turn'(terminal: HcTerminal, data: HcEventData['turn']): void
    /** @mode emit */
    'hc/finished'(terminal: HcTerminal, data: HcEventData['finished']): void
    /** @mode emit */
    'hc/removed'(address: string, last: HcTerminal | undefined): void
    /**
     * A fresh snapshot replaced everything the stream had said: the first one (`why: 'start'`), and every one after a
     * gap (a `missed`, a lost line, a core restart). State kept from events is re-read from it.
     * @mode emit
     */
    'hc/missed'(snapshot: HcSnapshot): void
    /** The floor started or stopped following a core (`coreChanged`: a new core, whose addresses start again). @mode emit */
    'hc/connection'(state: HcConnectionState): void
  }
}

export interface Config {
  /** `socket` (default): straight to the core's unix socket, never starting one. `spawn`: a command that reaches a remote core. */
  transport: 'socket' | 'spawn'
  /** The core socket. Default: as hc resolves it (HC_SOCKET, config.toml `socket`, `$XDG_RUNTIME_DIR/herdr-core/<HC_SESSION|default>.sock`). */
  socket?: string
  /** `spawn` only: the program that reaches a remote core's `herdr-core connect` (`ssh`); never this host's herdr-core. */
  bin?: string
  /** `spawn` only: its arguments (`['-o', 'BatchMode=yes', 'builder', 'herdr-core', 'connect']`). */
  args: string[]
  /** hc's `caller` for `port` (plan §2.6: `floor:<master id>`); unset, hc's calls carry none. `portAs` gives another. */
  callerName?: string
  /** Every call's least wait, ms (hc-client's per-method timeouts are longer where hc waits longer). */
  timeoutMs: number
  /** No event and no heartbeat for this long: the stream is dead (hc's heartbeat is every 15 s). */
  silenceMs: number
  backoffMinMs: number
  backoffMaxMs: number
  /** After refusing an incompatible core, how long before looking again. */
  recheckMs: number
}

/** What a row may give: every field has a default, or is optional. */
export type ConfigInput = Partial<Config>

const config: Schema<ConfigInput, Config> = Schema.object({
  transport: Schema.union([Schema.const('socket' as const), Schema.const('spawn' as const)]).default('socket')
    .description('socket: the core\'s unix socket, never starting a core. spawn: a command reaching a remote core.'),
  socket: Schema.string().description('The core socket; default as hc resolves it (HC_SOCKET, config.toml, $XDG_RUNTIME_DIR/herdr-core/default.sock).'),
  bin: Schema.string().description('spawn only: the program reaching a remote core (ssh). Never this host\'s herdr-core: its connect starts a core.'),
  args: Schema.array(Schema.string()).default(['connect']).description('spawn only: the program\'s arguments.'),
  callerName: Schema.string().description('hc\'s caller for the port (floor:<master id>).'),
  timeoutMs: Schema.natural().default(10_000),
  silenceMs: Schema.natural().default(45_000),
  backoffMinMs: Schema.natural().default(250),
  backoffMaxMs: Schema.natural().default(5_000),
  recheckMs: Schema.natural().default(30_000),
})

/** Why this configuration could start a core or cannot reach one, or null. */
function configProblem(config: Config, socket: string): string | null {
  if (config.transport === 'spawn') {
    if (!config.bin) return 'transport spawn needs `bin`: the program that reaches a remote core (ssh)'
    if (['herdr-core', 'hc'].includes(basename(config.bin))) {
      return `transport spawn would run ${config.bin} on this host, whose \`connect\` starts a core when none runs: use transport socket for this host's core`
    }
    return null
  }
  return socketPathProblem(socket)
}

/**
 * A start that cannot go on: logs `start_failed` and throws, so the row fails. The launcher's audit decides what that
 * means: hc is a required row, so at startup it reports the row and exits 1.
 */
function failStart(ctx: Context, why: string): never {
  ctx.logger.error('start_failed: %s', why)
  throw new Error(why)
}

/**
 * The named Cordis event an `hc/event` also tells, with its arguments (HcExtraEvents), or null: for the five types
 * feed.ts names itself, and for a terminal event about a terminal the stream never had.
 */
function namedEvent(event: HcEvent, terminal: HcTerminal | undefined): [name: string, ...args: unknown[]] | null {
  switch (event.type) {
    case 'doc':
      return [HC_NAMED_EVENTS.doc, event.data, ...(event.machine !== undefined ? [event.machine] : [])]
    case 'restarted':
      return terminal ? [HC_NAMED_EVENTS.restarted, terminal] : null
    case 'lost':
    case 'keep':
    case 'title':
    case 'labels':
    case 'size':
    case 'foreground':
      return terminal ? [HC_NAMED_EVENTS[event.type], terminal, event.data] : null
    default:
      return null
  }
}

/**
 * A consumer's handler that cannot throw into the facet that calls it: the facet's own handling of the same frame
 * (a doc watch's end, an attachment's close) still runs. The error goes to `failed`, the service's log. The connection
 * guards its channel handlers too (`onHandlerError`), so a throw that got past this would still not end the line.
 */
function guarded<A extends unknown[]>(handler: (...args: A) => void, failed: (error: unknown) => void): (...args: A) => void {
  return (...args) => {
    try {
      handler(...args)
    } catch (error) {
      failed(error)
    }
  }
}

/**
 * Ties a channel the caller opened to the caller's fiber: `close` runs once, when the returned disposer is called or
 * when that plugin unloads, whichever comes first. A fiber already gone closes it at once and throws (Cordis
 * INACTIVE_EFFECT).
 */
function tie(ctx: Context, close: () => unknown, label: string): () => Promise<void> {
  try {
    return ctx.effect(() => () => close(), label)
  } catch (error) {
    void Promise.resolve().then(close).catch(() => {})
    throw error
  }
}

class HcService extends Service {
  static Config = config

  /** The HcPort over the connection, with hc caller `callerName`. */
  readonly port: HcPort
  /** The one HcConnection to the core: `call` any hc method; it reconnects on the next call after the line ends. */
  readonly connection: HcConnection
  /** The socket (or, for spawn, the command) the floor reaches hc at. */
  readonly endpoint: string
  /** `terminal.keys` and `terminal.interrupt` (facets/input.ts). */
  readonly input: HcInput
  /** `terminal.wait` in full (`wait`, `children`) and `terminal.read` in full (`screen`) (facets/wait.ts). */
  readonly waits: HcWaits
  /** `file.read`, `file.write`, `file.edit` (facets/files.ts). */
  readonly files: HcFiles
  /** Git checkouts of a repository on the core's machine, made and removed by `machine.exec` argv git (facets/worktree.ts); hc has no worktree method. */
  readonly worktrees: HcWorktrees
  /** `machine.list`, `machine.connect`; read-only, no add, rename or rm (facets/fleet.ts). */
  readonly machines: HcMachines
  /** `server.status`, `rpc.discover`; read-only, no stop or restart (facets/fleet.ts). */
  readonly server: HcServer
  private readonly feed: HcFeed
  private readonly ports: Map<string, HcPort>
  private readonly listenerError: (error: unknown) => void
  private readonly facets: {
    launch: HcLaunch
    lifecycle: HcLifecycle
    exec: HcExec
    docs: HcDocs
    attach: HcAttach
    stream: HcStream
  }

  constructor(ctx: Context, config: Config) {
    super(ctx, 'hc')
    const socket = config.socket ?? coreSocket().path
    const problem = configProblem(config, socket)
    if (problem !== null) failStart(ctx, problem)
    this.endpoint = config.transport === 'spawn' ? [config.bin!, ...config.args].join(' ') : socket
    const listenerError = (error: unknown) => ctx.logger.error('an hc listener failed: %s', error instanceof Error ? error.stack ?? error.message : String(error))
    const options = { timeoutMs: config.timeoutMs, onHandlerError: listenerError }
    this.connection = config.transport === 'spawn'
      ? new HcConnection(() => spawnTransport(config.bin!, process.env, config.args), options)
      : new HcConnection(() => socketTransport(socket), options)
    this.listenerError = listenerError
    this.feed = new HcFeed(this.connection, {
      endpoint: this.endpoint,
      silenceMs: config.silenceMs,
      backoffMs: { min: config.backoffMinMs, max: config.backoffMaxMs },
      recheckMs: config.recheckMs,
      log: ctx.logger,
      onListenerError: this.listenerError,
      emit: (name, ...args) => {
        (ctx.emit as (name: string, ...args: unknown[]) => void)(`hc/${name}`, ...args)
        if (name !== 'event') return
        const named = namedEvent(...(args as [HcEvent, HcTerminal | undefined]))
        if (named) (ctx.emit as (name: string, ...args: unknown[]) => void)(...named)
      },
    })
    this.ports = new Map()
    this.port = this.portAs(config.callerName)
    // the facets: the same connection, gate and caller as `port`
    const facet: FacetOptions = {
      ...(config.callerName !== undefined ? { caller: config.callerName } : {}),
      gate: () => this.feed.gate(),
    }
    this.input = createHcInput(this.connection, facet)
    this.waits = createHcWaits(this.connection, facet)
    this.files = createHcFiles(this.connection, facet)
    this.machines = createHcMachines(this.connection, facet)
    this.server = createHcServer(this.connection, facet)
    this.facets = {
      launch: createHcLaunch(this.connection, facet),
      lifecycle: createHcLifecycle(this.connection, facet),
      exec: createHcExec(this.connection, facet),
      docs: createHcDocs(this.connection, facet),
      attach: createHcAttach(this.connection, facet),
      stream: createHcStream(this.connection, facet),
    }
    this.worktrees = createHcWorktrees(this.facets.exec)
    const { feed, connection } = this
    ctx.effect(() => {
      feed.start()
      // both steps are synchronous, and each runs whatever the one before did: a feed that fails to stop must not
      // leave the socket open. Cordis logs what the disposer throws.
      return () => {
        const failures: unknown[] = []
        for (const step of [() => feed.stop(), () => connection.close()]) {
          try {
            step()
          } catch (error) {
            failures.push(error)
          }
        }
        if (failures.length > 0) throw new AggregateError(failures, 'failed to dispose the hc service')
      }
    }, 'hc event feed and connection')
  }

  /** What the floor knows of its core now: whether it follows one, which, and why not. */
  get state(): HcConnectionState {
    return this.feed.state
  }

  /** @returns whether a snapshot of a compatible core is in and no gap opened since. */
  get connected(): boolean {
    return this.feed.state.connected
  }

  /** The terminals as the shared stream has them (live and kept-finished), empty while no core is followed. */
  terminals(): HcTerminal[] {
    return this.feed.terminals()
  }

  /**
   * @param address - the terminal's hc address.
   * @returns that terminal as the shared stream has it, or undefined.
   */
  terminal(address: string): HcTerminal | undefined {
    return this.feed.terminal(address)
  }

  /**
   * An HcPort whose calls carry hc caller `caller` (one per actor: a send then a wait follows that actor's turn).
   * @param caller - the hc caller name; undefined for the unnamed one.
   * @returns the same port for the same caller.
   */
  portAs(caller: string | undefined): HcPort {
    const key = caller ?? ''
    let port = this.ports.get(key)
    if (!port) {
      port = createHcPort(this.connection, {
        ...(caller !== undefined ? { caller } : {}),
        gate: () => this.feed.gate(),
        onListenerError: this.listenerError,
      })
      this.ports.set(key, port)
    }
    return port
  }

  /**
   * Any hc method, as hc-client's HcConnection.call: errors are HcError {kind, uncertain, hint}. A core the floor
   * refused (an incompatible one) is refused here too, unsent, as HcError `incompatible`.
   * @param method - the hc method.
   * @param params - its params; none for a method that takes none.
   * @param options - a timeout in ms, or `{ timeoutMs, signal }`.
   * @returns hc's result.
   */
  call<M extends HcMethod>(method: M, params?: HcMethods[M]['params'], options?: number | CallOptions): Promise<HcMethods[M]['result']> {
    const refused = this.feed.gate()
    if (refused) return Promise.reject(new HcError('incompatible', refused.message, refused.hint !== undefined ? { hint: refused.hint } : {}))
    return this.connection.call(method, params, options)
  }

  /**
   * A consumer of the one shared stream (the chat track's HcLike.subscribe): `snapshot` once a core is followed and
   * after every gap, `event` in between, `lost` when the stream goes. It ends with the plugin that subscribed, or with
   * the returned unsubscribe.
   * @param on - the consumer's handlers; one that throws is logged.
   * @returns the unsubscribe.
   */
  subscribe(on: HcFeedHandlers): () => void {
    const feed = this.feed
    const dispose = this.ctx.effect(() => feed.subscribe(on), 'hc.subscribe()')
    return () => void dispose()
  }

  /**
   * `terminal.run` with its whole surface, beside `port.run` and its floor policy (facets/launch.ts).
   * @param req - the program and everything hc's run takes.
   * @returns the terminal, and its output or wait result when asked for.
   */
  launch(req: HcLaunchRequest): Promise<HcLaunchResult> {
    return this.facets.launch(req)
  }

  /**
   * `terminal.keep`: keep a finished terminal (or stop keeping it) (facets/lifecycle.ts).
   * @param terminal - an address or a name.
   * @param keep - whether to keep it.
   * @returns the record after.
   */
  keep(terminal: string, keep: boolean): Promise<HcTerminal> {
    return this.facets.lifecycle.keep(terminal, keep)
  }

  /**
   * `terminal.put`: one file of at most 8 MiB into the terminal's directory (facets/lifecycle.ts).
   * @param terminal - an address or a name.
   * @param name - the file's name in that directory.
   * @param data - the bytes.
   * @returns the bytes written and the path.
   */
  put(terminal: string, name: string, data: Uint8Array): Promise<HcPutResult> {
    return this.facets.lifecycle.put(terminal, name, data)
  }

  /**
   * `machine.exec`: one command to its end, bytes in and out (facets/exec.ts).
   * @param req - `argv` or `line`, its directory, environment, input, the machine (`on`) and a timeout.
   * @returns its exit code or signal, stdout and stderr, and whether it timed out or was cut short.
   */
  exec(req: HcExecRequest): Promise<HcExecResult> {
    return this.facets.exec(req)
  }

  /**
   * `doc.get`, `doc.set`, the compare-and-set `update`, and `watch`, which ends with the plugin that opened it
   * (facets/docs.ts). A getter, so `watch` knows the caller's fiber: each read is a fresh object over the same facet.
   */
  get docs(): HcDocs {
    const ctx = this.ctx
    const docs = this.facets.docs
    const listenerError = this.listenerError
    return {
      ...docs,
      watch: async (names, on) => {
        const watch = await docs.watch(names, guarded(on, listenerError))
        const dispose = tie(ctx, () => watch.close(), 'hc.docs.watch()')
        return { close: () => dispose() }
      },
    }
  }

  /**
   * `terminal.attach` as a typed channel (facets/attach.ts); it detaches when the plugin that opened it unloads. A
   * handler that throws is logged.
   * @param terminal - an address or a name.
   * @param options - the grid and the other `terminal.attach` params (facets/attach.ts).
   * @param handlers - `onData` for the terminal's bytes, `onClose` with its exit code.
   * @returns the attachment: write, resize, close.
   */
  async attach(terminal: string, options: HcAttachOptions, handlers: HcAttachHandlers): Promise<HcAttachment> {
    const ctx = this.ctx
    const attachment = await this.facets.attach(terminal, options, {
      onData: guarded((bytes) => handlers.onData(bytes), this.listenerError),
      onClose: guarded((exitCode) => handlers.onClose(exitCode), this.listenerError),
    })
    const dispose = tie(ctx, () => attachment.close(), 'hc.attach()')
    // the attachment's own members (its `automaticInput` getter among them) through the prototype; `close` releases the tie
    return Object.create(attachment, { close: { value: () => dispose(), enumerable: true } }) as HcAttachment
  }

  /**
   * `events.subscribe` with all four filters (`labels`, `terminal`, `children_of`, `docs`), on a channel of its own
   * (facets/stream.ts); the shared feed is `subscribe`. A handler that throws is logged; the stream ends with the
   * plugin that opened it.
   * @param filter - the four `events.subscribe` filters.
   * @param on - every item; one that throws is logged.
   * @returns hc's snapshot and `close()`.
   */
  async stream(filter: HcFullSubscribeFilter, on: (item: HcStreamItem) => void): Promise<HcSubscription> {
    const ctx = this.ctx
    const subscription = await this.facets.stream(filter, guarded(on, this.listenerError))
    const dispose = tie(ctx, () => subscription.close(), 'hc.stream()')
    return { seq: subscription.seq, terminals: subscription.terminals, close: () => void dispose() }
  }

  /**
   * One program as a labelled terminal, to its end, in DSH's job words (program.ts, over `port`).
   * @param spec - the argv, directory, name and labels; check-in and deadline seconds; whether to remove the terminal
   *   after.
   * @returns the status (`completed`, `failed`, `killed`), exit code, detail and the screen's tail.
   */
  program(spec: ProgramSpec): Promise<ProgramOutcome> {
    return runProgram(this.port, spec)
  }
}

export type { HcService }
export default HcService
