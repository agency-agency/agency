// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/control/src/plugin.ts
// Changed: Lifted into commands-socket: serve ctx.commands over a local Unix control socket via @agency/rpc's createControlServer, with hello identity resolvers, an optional roles filter, CommandError converted into ControlError (its data and uncertain flag kept), an unexpected failure logged, and the socket closed (and its file removed) on dispose. A `hello` answers what the resolver's caller carries as `hello` (a worker's Ticket, Assignment and recipe), and `listen` serves the same table on a second path with its own resolvers (the floor's worker-only socket).

import { createControlServer, ControlError, ERROR_CODES, controlSocketPath, type ControlServer } from '@agency/rpc'
import { CommandError, type Caller } from '@agency/commands'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

/**
 * Resolves a `hello` to its caller: `undefined` is "not mine" (the next resolver is asked), a thrown `ControlError` refuses
 * the connection. A caller may carry `hello`, the object the `hello` call answers (default `{ role }`): a worker's Ticket,
 * Assignment and recipe ride there, and every command sees the whole caller.
 */
export type Resolver = (hello: Record<string, unknown>) => Caller | undefined | Promise<Caller | undefined>

/** A further socket on the same table. */
export interface ListenOptions {
  /** Where it listens. */
  path: string
  /** Only these roles may greet; default any. */
  roles?: string[]
  /** The resolvers of this socket alone. A `hello` none of them claims is refused: there is no implicit person here. */
  identify: Resolver[]
}

/** A socket `listen` opened. */
export interface Listener {
  readonly path: string
  /** Stops it and removes its file; the plugin's disposal does the same. */
  close(): Promise<void>
}

/** `ctx.commandsSocket`: the command table, served over a local Unix control socket. */
export interface CommandsSocket {
  /** The path the server listens on. */
  readonly path: string
  /** Register an identity resolver for `hello`; the disposer removes only this resolver. */
  identify(resolver: Resolver): () => void
  /** Serve the same table on a second path, with its own resolvers; it closes with the plugin, or with `close`. */
  listen(options: ListenOptions): Promise<Listener>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    commandsSocket: CommandsSocket
  }
}

export const name = 'commands-socket'
export const inject = ['commands']

export interface Config {
  /**
   * The socket path; default `controlSocketPath({ profile })`: `$AGENCY_FLOOR_SOCKET`, else
   * `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`. The floor hands its workers the worker-only socket beside that default
   * path, so move the socket with `$AGENCY_FLOOR_SOCKET` rather than with this key when the floor runs here.
   */
  path?: string
  /** The profile whose default socket this is; default the profile `agency serve` runs, else `floor`. */
  profile?: string
  /** When set, a `hello` passes only if the caller role is listed (or `*` is). */
  roles?: string[]
}

/** Every field has a default, or is optional. */
export const Config: Schema<Config> = Schema.object({
  path: Schema.string().description('The socket path; default $AGENCY_FLOOR_SOCKET, else $XDG_RUNTIME_DIR/agency-floor/<profile>.sock.'),
  profile: Schema.string().description('The profile whose default socket this is; default the profile agency serve runs, else floor.'),
  roles: Schema.array(Schema.string()).description('When set, a hello passes only if the caller role is listed (or * is).'),
})

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The profile `agency serve` runs (the boot launcher's `profileContext`), else `floor`. */
function servedProfile(ctx: Context): string {
  return (ctx.get('profileContext' as never) as { name?: string } | undefined)?.name ?? 'floor'
}

interface ServeOptions {
  path: string
  roles: string[] | undefined
  /** The resolvers asked for a `hello`, read at each one so a later `identify` counts. */
  resolvers(): readonly Resolver[]
  /** A `hello` nothing claims is the person (the core's own socket) or refused (a socket made for workers). */
  implicitPerson: boolean
}

/** One server over the table: the identity of each connection from its `hello`, then each call through `ctx.commands`. */
function serve(ctx: Context, options: ServeOptions): Promise<ControlServer> {
  const { roles } = options
  const allowed = (role: string) => roles === undefined || roles.length === 0 || roles.includes('*') || roles.includes(role)
  return createControlServer({
    path: options.path,
    onHello: async (params) => {
      let caller: Caller | undefined
      for (const resolver of options.resolvers()) {
        const resolved = await resolver(params)
        if (resolved !== undefined) {
          caller = resolved
          break
        }
      }
      if (caller === undefined) {
        if (!options.implicitPerson) throw new ControlError('forbidden', 'this socket takes no hello that no identity resolver claims')
        caller = { role: 'person' }
      }
      if (!allowed(caller.role)) {
        throw new ControlError('forbidden', `caller role "${caller.role}" is not one of ${JSON.stringify(roles)}`)
      }
      return { identity: caller, result: isRecord(caller.hello) ? caller.hello : { role: caller.role } }
    },
    dispatch: async (method, params, call) => {
      const targetMethod = method === 'rpc.discover' ? 'commands.schema' : method
      if (!allowed(call.identity.role)) throw new ControlError('forbidden', `caller role "${call.identity.role}" is not served on this socket`)
      if (!ctx.commands.has(targetMethod)) {
        throw new ControlError('not_found', `unknown command "${targetMethod}"`, { code: ERROR_CODES.methodNotFound, hint: 'commands ls lists the commands your role may call' })
      }
      try {
        // Params go to the table as they came: it refuses a scalar, a null or an array itself.
        return await ctx.commands.dispatch(targetMethod, params as Record<string, unknown> | undefined, {
          caller: call.identity,
          signal: call.connection.signal,
          notify: (p) => call.connection.notify(method, p),
          close: () => call.connection.close(),
        })
      } catch (error) {
        if (error instanceof CommandError) {
          throw new ControlError(error.kind, error.message, {
            ...error.hint !== undefined ? { hint: error.hint } : {},
            ...error.data !== undefined ? { data: error.data } : {},
            ...error.uncertain ? { uncertain: true } : {},
          })
        }
        throw error
      }
    },
    // What the server answers `internal`: a handler's own failure, a stream line too long to send. The caller sees only
    // the message, so the stack goes to the log.
    onError: (error, where) => {
      ctx.logger.error('%s failed on %s: %s', where.method ?? 'a connection', options.path, error instanceof Error ? error.stack ?? error.message : String(error))
    },
  })
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const path = config.path ?? controlSocketPath({ profile: config.profile ?? servedProfile(ctx) })
  const resolvers: Resolver[] = []

  function identify(resolver: Resolver): () => void {
    resolvers.push(resolver)
    return () => {
      const index = resolvers.indexOf(resolver)
      if (index !== -1) resolvers.splice(index, 1)
    }
  }

  // Every server this plugin opened: the socket of the table and each `listen`. Disposal waits for one being opened and
  // closes them all.
  const servers = new Set<ControlServer>()
  await ctx.effect(async () => {
    servers.add(await serve(ctx, { path, roles: config.roles, resolvers: () => resolvers, implicitPerson: true }))
    return async () => { await Promise.all([...servers].map(server => server.close())) }
  }, 'commands-socket')

  async function listen(options: ListenOptions): Promise<Listener> {
    const own = await serve(ctx, { path: options.path, roles: options.roles, resolvers: () => options.identify, implicitPerson: false })
    servers.add(own)
    return { path: own.path, close: async () => { servers.delete(own); await own.close() } }
  }

  ctx.provide('commandsSocket', { path, identify, listen })
}
