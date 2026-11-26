// The `control` Cordis plugin (plan P2 F12): the floor's control socket. It answers the method table of `protocol.ts` for the
// person, the floor's workers and the brain. Beside it listens the worker-only socket (`<profile>.worker.sock`, R22), the
// one the floor's workers are handed: there a `hello` must prove a Ticket's worker with its launch token, and only the
// worker methods answer. It provides `ctx.control`, through which other plugins add methods
// (`register(method, handler, {roles})` returns a disposer; wrap it in the plugin's own `ctx.effect`). A row names it
// `@factory-floor/control/plugin`. A start that fails (a floor already on the socket, a path too long) logs `start_failed`
// and exits 1, since Cordis would only log it.
import { readFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@factory-floor/hc/service'
import type { FloorRuntime } from '@factory-floor/floor/runtime-types'
import { executorNudgeMax } from '@factory-floor/floor/views-sql'
import { controlSocketPath, workerSocketPath } from './env.ts'
import { installBuiltins } from './handlers/index.ts'
import { resolveHello, resolveWorkerHello } from './handlers/identity.ts'
import type { ControlFloor, ControlHc, HandlerDeps } from './handlers/port.ts'
import { ControlRouter, type ControlCaller, type ControlHandler, type RegisterOptions } from './handlers/router.ts'
import { WORKER_SOCKET_ROLE, type ControlRole } from './protocol.ts'
import { createControlServer, type ControlServer } from './server.ts'
import { ControlError } from './wire.ts'

/** `ctx.control`: the socket the floor listens on, and the methods on it. */
export interface Control {
  /** The control socket's path. */
  readonly path: string
  /** The worker-only socket beside it (`workerSocketPath(path)`), the one the floor hands its workers. */
  readonly workerPath: string
  /** Adds a method for the callers `roles` names; returns the disposer. @throws when the method is taken. */
  register(method: string, handler: ControlHandler, options: RegisterOptions): () => void
  /** The methods answered now, with their roles. */
  methods(): { method: string; roles: readonly ControlRole[] }[]
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    control: Control
  }
}

export const name = 'control'
export const inject = ['orchestrator', 'hc']

export interface Config {
  /** The socket path; default `$AGENCY_FLOOR_SOCKET`, else `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`. */
  socket?: string
  /** The profile whose default socket this is; default the profile `agency serve` runs, else `floor` (as the orchestrator reads it). */
  profile?: string
  /** Idle nudges a worker may get before it needs its person, for `needs-me`; default the floor executor's `idleNudgeMax`. */
  idleNudgeMax?: number
  /** How often `events.watch` reads new event rows (and, for relay frames, the workers), in milliseconds. */
  watchPollMs: number
  /** How long an ended worker keeps its relay row, in minutes. */
  relayKeepEndedMinutes: number
}
/** What a row may give: every field has a default, or is optional. */
export type ConfigInput = Partial<Config>
export const Config: Schema<ConfigInput, Config> = Schema.object({
  socket: Schema.string().description('The control socket; default $AGENCY_FLOOR_SOCKET, else $XDG_RUNTIME_DIR/agency-floor/<profile>.sock.'),
  profile: Schema.string().description('The profile whose default socket this is; default the served profile, else floor.'),
  idleNudgeMax: Schema.natural().description('Idle nudges before a worker needs its person; default the executor\'s idleNudgeMax, else 2.'),
  watchPollMs: Schema.natural().min(50).default(500).description('How often events.watch reads new event rows, in milliseconds.'),
  relayKeepEndedMinutes: Schema.natural().default(60).description('How long an ended worker keeps its row in the relay frames (agency relay), in minutes.'),
})

/** The profile `agency serve` runs (the boot launcher's `profileContext`), else `floor`. */
function servedProfile(ctx: Context): string {
  return (ctx.get('profileContext' as never) as { name?: string } | undefined)?.name ?? 'floor'
}

/** This build's version, which `hello` reports. */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version

/** What `startControl` needs: the handlers' dependencies and the socket path. */
export interface ControlOptions extends Omit<HandlerDeps, 'version'> {
  path: string
  /** The worker-only socket; default `workerSocketPath(path)`. */
  workerPath?: string
  version?: string
}

/**
 * The control server and the worker-only one beside it, with their router and built-in handlers; `close` stops both and
 * removes the sockets.
 */
export async function startControl(options: ControlOptions): Promise<Control & { server: ControlServer; workerServer: ControlServer; close(): Promise<void> }> {
  const deps: HandlerDeps = { ...options, version: options.version ?? VERSION }
  const router = new ControlRouter()
  const builtins = installBuiltins(router, deps)
  const host = { store: deps.floor.store, masterId: deps.floor.masterId, version: deps.version, core: () => deps.hc.state.core?.id ?? null }
  const server = await createControlServer<ControlCaller>({
    path: options.path,
    onHello: params => resolveHello(host, params),
    dispatch: (method, params, call) => router.dispatch(method, params,
      { identity: call.identity.identity, hello: call.identity.hello, signal: call.connection.signal, connection: call.connection }),
    ...options.onError ? { onError: options.onError } : {},
  })
  let workerServer: ControlServer
  try {
    workerServer = await createControlServer<ControlCaller>({
      path: options.workerPath ?? workerSocketPath(server.path),
      onHello: params => resolveWorkerHello(host, params),
      dispatch: (method, params, call) => {
        // resolveWorkerHello gives no other identity; this keeps the socket's rule in one more place than the hello.
        if (call.identity.identity.role !== WORKER_SOCKET_ROLE) throw new ControlError('forbidden', 'the worker socket serves the workers of Tickets only')
        return router.dispatch(method, params,
          { identity: call.identity.identity, hello: call.identity.hello, signal: call.connection.signal, connection: call.connection })
      },
      ...options.onError ? { onError: options.onError } : {},
    })
  } catch (error) {
    builtins()
    await server.close()
    throw error
  }
  return {
    path: server.path, workerPath: workerServer.path, server, workerServer,
    register: (method, handler, registration) => router.register(method, handler, registration),
    methods: () => router.methods(),
    close: async () => { builtins(); await Promise.all([server.close(), workerServer.close()]) },
  }
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  try {
    // The composition (F8) is the ControlFloor the handlers use: this assignment is the compile-time check that it still is.
    const floor: ControlFloor = (ctx as unknown as { orchestrator: FloorRuntime }).orchestrator
    const hc: ControlHc = ctx.hc
    const control = await startControl({
      // The orchestrator hands its workers the worker-only socket beside the same path (workerSocketPath of controlSocketPath
      // of the served profile): set $AGENCY_FLOOR_SOCKET rather than this row's `socket` to move both.
      floor, hc, path: config.socket ?? controlSocketPath({ profile: config.profile ?? servedProfile(ctx) }),
      idleNudgeMax: config.idleNudgeMax ?? executorNudgeMax(floor.executor),
      watchPollMs: config.watchPollMs,
      relayKeepEndedMs: config.relayKeepEndedMinutes * 60_000,
      webPort: () => (ctx.get('webServer') as { port?: number } | undefined)?.port ?? null,
      onError: (error, where) => { ctx.logger.error('control %s failed: %s', where.method ?? 'connection', error instanceof Error ? error.stack ?? error.message : String(error)) },
    })
    ctx.effect(() => async () => { await control.close() }, 'control socket')
    ctx.provide('control', { path: control.path, workerPath: control.workerPath, register: control.register, methods: control.methods })
    ctx.logger.info('control socket at %s; the workers\' socket at %s', control.path, control.workerPath)
  } catch (error) {
    ctx.logger.error('start_failed: %s', error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
