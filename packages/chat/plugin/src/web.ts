// The `chat-web` Cordis plugin: the /chat page on the floor's web server, split from the headless `chat` plugin (T7b).
// It injects the chat service and `webServer`, builds the page client into `<chat state dir>/client` at start and mounts the
// page while the web server runs. It is the only module of this package that imports chat-web or the web server, and its
// row is off in `@factory-floor/bundle-chat`: a profile that wants the page lists `bundle-web` and turns this row on.
// A function plugin: named exports only.
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { mountChat } from '@factory-floor/chat-web'
import type {} from '@factory-floor/store/plugin'
import type {} from '@factory-floor/webserver'
import type {} from './index.ts'

export const name = 'chat-web'
export const inject = ['chat', 'store']

export interface Config {
  /** The chat state folder the client is built under; default `<store state dir>/chat`, the `chat` row's own. */
  stateDir?: string
  /** The page's mount path. */
  base: string
  /** Whether the page client is built into `<stateDir>/client` at start; false serves chat-web's own `dist/client`. */
  client: boolean
  /** Host header values (`name` or `name:port`) the page accepts besides the loopback names. */
  allowedHosts: string[]
}
/** What a row may give: every field has a default, or is optional. */
export type ConfigInput = Partial<Config>
export const Config: Schema<ConfigInput, Config> = Schema.object({
  stateDir: Schema.string().description('The chat state folder; default <store state dir>/chat.'),
  base: Schema.string().default('/chat').description('The page\'s mount path.'),
  client: Schema.boolean().default(true).description('Build the page client into <stateDir>/client at start.'),
  allowedHosts: Schema.array(Schema.string()).default([]).description('Host header values accepted besides the loopback names.'),
})

export async function apply(ctx: Context, config: Config): Promise<void> {
  const chat = ctx.chat
  const stateDir = config.stateDir ?? join(ctx.store.stateDir, 'chat')
  const assetsDir = config.client ? await buildClientInto(join(stateDir, 'client'), (line) => { ctx.logger.warn('%s', line) }) : undefined
  // Mounted while the web server runs: the sub-plugin waits for `webServer` and its effect unmounts with it.
  void ctx.inject(['webServer'], (web) => {
    web.effect(() => mountChat(web.webServer, chat, {
      base: config.base, allowedHosts: config.allowedHosts, ...(assetsDir !== undefined ? { assetsDir } : {}),
    }), 'chat page')
    web.logger.info('chat page at %s/ on the floor web server', config.base)
  })
}

/** Builds the page client (chat-web's esbuild recipe) into `outDir`; on a failure the page is served without it. */
async function buildClientInto(outDir: string, warn: (line: string) => void): Promise<string | undefined> {
  try {
    const build = await import('@factory-floor/chat-web/build' as string) as { buildClient(o: { outDir: string; quiet: boolean }): Promise<unknown> }
    await build.buildClient({ outDir, quiet: true })
    return outDir
  } catch (error) {
    warn(`the chat page client was not built (${error instanceof Error ? error.message : String(error)}); the page has no client`)
    return undefined
  }
}
