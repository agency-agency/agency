// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/control/src/plugin.ts
// Changed: Lifted into commands-socket: serve ctx.commands over a local Unix control socket via @agency/rpc's createControlServer, with hello identity resolvers, an optional roles filter, CommandError converted into ControlError, and the socket closed (and its file removed) on dispose.

import { createControlServer, ControlError, coreSocketPath } from '@agency/rpc'
import { CommandError, type Caller } from '@agency/commands'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

/** `ctx.commandsSocket`: the command table, served over a local Unix control socket. */
export interface CommandsSocket {
  /** The path the server listens on. */
  readonly path: string
  /** Register an identity resolver for `hello`; the disposer removes only this resolver. */
  identify(resolver: (hello: Record<string, unknown>) => Caller | undefined | Promise<Caller | undefined>): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    commandsSocket: CommandsSocket
  }
}

export const name = 'commands-socket'
export const inject = ['commands']

export interface Config {
  /** The socket path; default `coreSocketPath({ profile })`. */
  path?: string
  /** The profile whose default socket this is; default `core`. */
  profile?: string
  /** When set, a `hello` passes only if the caller role is listed (or `*` is). */
  roles?: string[]
}

/** Every field has a default, or is optional. */
export const Config: Schema<Config> = Schema.object({
  path: Schema.string(),
  profile: Schema.string(),
  roles: Schema.array(Schema.string()),
})

/** JSON-RPC params as a record, or undefined when they are absent or not an object. */
function asRecordOrUndefined(params: unknown): Record<string, unknown> | undefined {
  if (params === undefined || params === null || typeof params !== 'object' || Array.isArray(params)) {
    return undefined
  }
  return params as Record<string, unknown>
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const path = config.path ?? coreSocketPath({ profile: config.profile ?? 'core' })
  const resolvers: Array<(hello: Record<string, unknown>) => Caller | undefined | Promise<Caller | undefined>> = []

  function identify(resolver: (hello: Record<string, unknown>) => Caller | undefined | Promise<Caller | undefined>): () => void {
    resolvers.push(resolver)
    return () => {
      const index = resolvers.indexOf(resolver)
      if (index !== -1) resolvers.splice(index, 1)
    }
  }

  const server = await createControlServer<Caller>({
    path,
    onHello: async (params) => {
      let caller: Caller | undefined
      for (const resolver of resolvers) {
        const resolved = await resolver(params)
        if (resolved !== undefined) {
          caller = resolved
          break
        }
      }
      if (caller === undefined) caller = { role: 'person' }
      if (config.roles !== undefined && config.roles.length > 0 && !config.roles.includes('*') && !config.roles.includes(caller.role)) {
        throw new ControlError('forbidden', `caller role "${caller.role}" is not one of ${JSON.stringify(config.roles)}`)
      }
      return { identity: caller, result: { role: caller.role } }
    },
    dispatch: async (method, params, call) => {
      const targetMethod = method === 'rpc.discover' ? 'commands.schema' : method
      try {
        return await ctx.commands.dispatch(targetMethod, asRecordOrUndefined(params), {
          caller: call.identity,
          signal: call.connection.signal,
          notify: (p) => call.connection.notify(method, p),
        })
      } catch (error) {
        if (error instanceof CommandError) {
          throw new ControlError(error.kind, error.message, error.hint !== undefined ? { hint: error.hint } : {})
        }
        throw error
      }
    },
  })

  ctx.effect(() => () => server.close(), 'commands-socket')
  ctx.provide('commandsSocket', { path: server.path, identify })
}
