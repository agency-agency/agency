// The `control` Cordis plugin: the floor's methods as rows of the core's command table (plan P2 F12). It adds each method
// of `protocol.ts` to `ctx.commands` with its roles and parameters, resolves the floor's identities (the person, a Ticket's
// worker) for the `hello` of the one socket the `commands-socket` row serves, and opens the worker-only socket
// beside it (`<profile>.worker.sock`, R22) on the same server code: there a `hello` must prove a Ticket's worker with its
// launch token, and only the worker methods answer. It provides `ctx.control`, through which other plugins add methods
// (`register(method, handler, {roles})` returns a disposer; wrap it in the plugin's own `ctx.effect`). A row names it
// `@factory-floor/control/plugin`; the bundle lists the core's rows first. A start that fails (a method taken, a floor
// already on the worker socket, a path too long) logs `start_failed` and rejects: the row fails, and the launcher's audit
// (control is a required row) reports it and disposes the tree under its bound.
import { readFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@factory-floor/hc/service'
import type { FloorRuntime } from '@factory-floor/floor/runtime-types'
import { executorNudgeMax } from '@factory-floor/floor/views-sql'
import { resolveHello, resolveWorkerHello } from './handlers/identity.ts'
import { workerSocketPath } from '@agency/rpc'
import type {} from '@agency/commands'
import type {} from '@agency/commands-socket'
import type { ControlFloor, ControlHc, HandlerDeps } from './handlers/port.ts'
import type { ControlHandler, HandlerConnection, RegisterOptions } from './handlers/router.ts'
import type { ControlRole } from './protocol.ts'
import { callerOf, commandOf, floorMethods, mapFloorError } from './commands.ts'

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
export const inject = ['orchestrator', 'hc', 'commands', 'commandsSocket']

export interface Config {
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
  idleNudgeMax: Schema.natural().description('Idle nudges before a worker needs its person; default the executor\'s idleNudgeMax, else 2.'),
  watchPollMs: Schema.natural().min(50).default(500).description('How often events.watch reads new event rows, in milliseconds.'),
  relayKeepEndedMinutes: Schema.natural().default(60).description('How long an ended worker keeps its row in the relay frames (agency relay), in minutes.'),
})

/** This build's version, which `hello` reports. */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version

/** What `installControl` needs: the handlers' dependencies. */
export type ControlOptions = Omit<HandlerDeps, 'version'> & { version?: string }

/**
 * Adds the floor's rows to `ctx.commands`, its identities to `ctx.commandsSocket`, and the worker-only socket on the same
 * server code; the Context's `commands` and `commandsSocket` services must be there. `close` removes the rows and the
 * resolvers and stops the worker socket.
 */
export async function installControl(ctx: Context, options: ControlOptions): Promise<Control & { close(): Promise<void> }> {
  const deps: HandlerDeps = { ...options, version: options.version ?? VERSION }
  const host = { store: deps.floor.store, masterId: deps.floor.masterId, version: deps.version, core: () => deps.hc.state.core?.id ?? null }
  const disposers: (() => void | Promise<void>)[] = []
  const registered = new Map<string, readonly ControlRole[]>()
  // A stream outlives its answer, on the core's socket, which outlives these rows: each stream still open ends with them, so
  // none keeps polling a floor that is going (its Store's statements are finalized once the floor stops).
  const streams = new Set<HandlerConnection>()
  const register = (method: string, handler: ControlHandler, registration: RegisterOptions): (() => void) => {
    if (method === 'hello') throw new Error('hello belongs to the control socket')
    const row = commandOf(method, handler, registration)
    const served: ControlHandler = row.stream ? (params, call) => {
      streams.add(call.connection)
      call.signal.addEventListener('abort', () => { streams.delete(call.connection) }, { once: true })
      return handler(params, call)
    } : handler
    const dispose = ctx.commands.register(row.stream ? commandOf(method, served, registration) : row)
    registered.set(method, [...registration.roles])
    return () => { dispose(); registered.delete(method) }
  }
  try {
    for (const { method, handler, roles } of floorMethods(deps)) disposers.push(register(method, handler, { roles }))
  } catch (error) {
    for (const dispose of disposers.reverse()) await dispose()
    throw error
  }
  disposers.push(ctx.commands.mapError(mapFloorError))
  disposers.push(ctx.commandsSocket.identify(hello => callerOf(resolveHello(host, hello))))
  const workerPath = workerSocketPath(ctx.commandsSocket.path)
  try {
    const worker = await ctx.commandsSocket.listen({ path: workerPath, roles: ['worker'], identify: [hello => callerOf(resolveWorkerHello(host, hello))] })
    disposers.push(() => worker.close())
  } catch (error) {
    for (const dispose of disposers.reverse()) await dispose()
    throw error
  }
  return {
    path: ctx.commandsSocket.path, workerPath, register,
    methods: () => [...registered].map(([method, roles]) => ({ method, roles })).sort((a, b) => a.method.localeCompare(b.method)),
    close: async () => {
      for (const dispose of disposers.splice(0).reverse()) await dispose()
      for (const connection of [...streams]) connection.close()
      streams.clear()
    },
  }
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  try {
    // The composition (F8) is the ControlFloor the handlers use: this assignment is the compile-time check that it still is.
    const floor: ControlFloor = (ctx as unknown as { orchestrator: FloorRuntime }).orchestrator
    const hc: ControlHc = ctx.hc
    const control = await installControl(ctx, {
      floor, hc,
      idleNudgeMax: config.idleNudgeMax ?? executorNudgeMax(floor.executor),
      watchPollMs: config.watchPollMs,
      relayKeepEndedMs: config.relayKeepEndedMinutes * 60_000,
      webPort: () => (ctx.get('webServer') as { port?: number } | undefined)?.port ?? null,
      onError: (error, where) => { ctx.logger.error('control %s failed: %s', where.method ?? 'connection', error instanceof Error ? error.stack ?? error.message : String(error)) },
    })
    ctx.effect(() => async () => { await control.close() }, 'control rows and worker socket')
    ctx.provide('control', { path: control.path, workerPath: control.workerPath, register: control.register, methods: control.methods })
    ctx.logger.info('control rows on the command table; the control socket at %s, the workers\' socket at %s', control.path, control.workerPath)
  } catch (error) {
    // Not `process.exit`: the row fails, and the launcher's audit (a required row) reports `start_failed` and disposes the tree
    // under its bound, which an exit from here would skip (the Store lock, the hc service and the socket would be left to the OS).
    ctx.logger.error('start_failed: %s', error instanceof Error ? error.message : String(error))
    throw error
  }
}
