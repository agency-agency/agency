// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/sdk/server/src/index.ts (the function-plugin shape: `name`, `inject`, `Config`, `apply`, no default export, and `ctx.effect(() => { transport.start(); return async () => {…} }, 'jsonrpc.serve')`) and packages/sdk/protocol/src/transport.ts (JsonRpcLineTransport); agency-agency/agency@0c1631b (nov-spike) packages/agency/commands-socket/src/index.ts (Config.path, dispatch through ctx.commands with a signal and notify, the handler-failure log, the socket removed on dispose).
// Changed: a function plugin and not a Service class (it provides nothing); one JsonRpcLineTransport per accepted connection and no hello, identity, roles, resolvers, second socket, `rpc.discover` alias or ControlError mapping; the default path is rpc's controlSocketPath of the profile name from `profileContext` (`config.path` first), with no default profile name; the socket is listened on inside `await ctx.effect(async …)` (DSH's webserver shape), so a core that cannot listen fails this row.
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { CommandError } from '@agency-agency/commands'
import { controlSocketPath, listenOnSocket } from '@agency-agency/rpc'
import { JsonRpcLineTransport } from '@agency-agency/sdk-protocol'
// Type-only: the launcher's `profileContext`, read with `get` as DSH's plugin-market reads it.
import type {} from '@agency-agency/app-boot'

export const name = 'commands-socket'
export const inject = ['commands']

export interface CommandsSocketConfig {
  /** The socket path; default `controlSocketPath` of the profile: `$AGENCY_CORE_SOCKET`, else `$XDG_RUNTIME_DIR/agency-core/<profile>.sock`, else `/tmp/agency-core-<uid>/<profile>.sock`. */
  path?: string
}

export const Config: Schema<CommandsSocketConfig> = Schema.object({
  path: Schema.string().description('The socket path; default $AGENCY_CORE_SOCKET, else $XDG_RUNTIME_DIR/agency-core/<profile>.sock, else /tmp/agency-core-<uid>/<profile>.sock.'),
})

/**
 * Serve `ctx.commands` on the core's Unix socket. Each connection is one JSON-RPC line transport: a request's method
 * is the command name and its params are the command's params, a notification the handler sends is a notification of
 * the same method on that connection, and the call's signal aborts when the connection ends. The socket opens when
 * the plugin starts (a path that is taken, or a directory that is not ours, fails the plugin) and closes, its file
 * removed, when the plugin is disposed.
 */
export async function apply(ctx: Context, config: CommandsSocketConfig): Promise<void> {
  // The launcher provides `profileContext` to every row; a Context built without it has none, and Cordis has no optional
  // `inject`, so it is read with `get`, as DSH's plugin-market does.
  const profile = ctx.get('profileContext')
  const path = config.path ?? controlSocketPath({ profile: profile?.name })
  // As DSH's webserver and directory-picker-auto do: the plugin is active only once the effect has run, and a refusal fails it.
  await ctx.effect(async () => {
    const server = await listenOnSocket({
      path,
      onConnection(socket) {
        const abort = new AbortController()
        const transport = new JsonRpcLineTransport(socket, socket)
        transport.onRequest(async (method, params) => {
          try {
            return await ctx.commands.dispatch(method, params, {
              signal: abort.signal,
              notify: (notification) => {
                if (socket.destroyed || socket.writableEnded) return false
                transport.notify(method, notification)
                return true
              },
            })
          } catch (error) {
            if (!(error instanceof CommandError)) {
              ctx.logger.error('%s failed on %s: %s', method, path, error instanceof Error ? error.stack ?? error.message : String(error))
            }
            throw error
          }
        })
        socket.on('error', () => socket.destroy())
        socket.once('close', () => {
          abort.abort()
          transport.close()
        })
        transport.start()
      },
    })
    return async () => { await server.close() }
  }, 'commands-socket.listen')
}
