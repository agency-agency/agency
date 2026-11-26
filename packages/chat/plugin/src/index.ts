// The `chat` Cordis plugin (plan P3 C9; orchestrator resolutions 15-17). It builds one ChatService over the floor's
// `hc` service and provides it as `ctx.chat`:
// - hc: `hcAdapter(ctx.hc)`, the one shared stream and the service's own calls; no second connection (resolution 15);
// - state: `<store state dir>/chat`, the approval hub in `<that>/approvals`, the page client built into `<that>/client`;
// - launch: `floor/worker-launch` decorates each worker launch, `floor/worker-started` binds its transcript (the
//   `floor.chat.*` labels through `terminal.label`), `floor/worker-ended` forgets its held approvals (resolution 17);
// - usage: `floor/worker-usage` answers the tokens a worker's transcript says it used (N4: a workflow budget's charge);
// - web: the `/chat` prefix on the floor's `webServer`, mounted while that service runs.
// A row names it `@factory-floor/chat-plugin` (bundle `@factory-floor/bundle-chat`). A function plugin: named exports
// only, no default export (a default next to them makes the Loader drop `inject`).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { ChatService, readerOf, type ApprovalHooks, type ApprovalsPort } from '@factory-floor/chat'
import { chatApprovals } from '@factory-floor/chat/approvals'
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import { mountChat } from '@factory-floor/chat-web'
import type {} from '@factory-floor/floor'
import type {} from '@factory-floor/hc/service'
import type {} from '@factory-floor/store/plugin'
import type {} from '@factory-floor/webserver'
import { hcAdapter } from './hc-adapter.ts'
import { ChatLaunches } from './launch.ts'

export { hcAdapter, type HcServiceSurface } from './hc-adapter.ts'
export { ChatLaunches, isNodeWrapper, refOfView, SESSION_PLACEHOLDER, type ChatLaunchesOptions, type ChatLaunchSide } from './launch.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The chat API over hc (plan P3 §3.3): ChatApi plus prepareLaunch and bind. */
    chat: ChatService
  }
}

export const name = 'chat'
export const inject = ['hc', 'store']

export interface Config {
  /** The chat state folder; default `<store state dir>/chat`. */
  stateDir?: string
  /** The harness readers, by id, tried in this order. */
  readers: string[]
  /** Whether Claude workers get the private per-launch approval hook (`--settings`, Claude 2.1.286 or newer). */
  approvals: boolean
  /** hc's ledger name for chat sends and label writes. */
  caller: string
  /** Whether the page is mounted on the floor's web server. */
  web: boolean
  /** The page's mount path. */
  base: string
  /** Whether the page client is built into `<stateDir>/client` at start; false serves chat-web's own `dist/client`. */
  client: boolean
  /** Host header values (`name` or `name:port`) the page accepts besides the loopback names. */
  allowedHosts: string[]
  /**
   * N3 (spike): how often the screen of a working worker that a page follows is read for the live preview, in ms
   * (one hc `terminal.read` each); 0 turns the preview off for every worker. N3b: only a worker labelled
   * `floor.chat.live=1` is read at all (the per-worker opt-in), and the text is redacted before the page gets it.
   */
  livePollMs: number
}
/** What a row may give: every field has a default, or is optional. */
export type ConfigInput = Partial<Config>
export const Config: Schema<ConfigInput, Config> = Schema.object({
  stateDir: Schema.string().description('The chat state folder; default <store state dir>/chat.'),
  readers: Schema.array(Schema.string()).default(['claude', 'codex', 'dsh', 'opencode']).description('The harness readers, by id, in the order tried.'),
  approvals: Schema.boolean().default(true).description('The private per-launch approval hook for Claude workers.'),
  caller: Schema.string().default('floor:chat').description('hc\'s ledger name for chat sends and label writes.'),
  web: Schema.boolean().default(true).description('Mount the page on the floor web server.'),
  base: Schema.string().default('/chat').description('The page\'s mount path.'),
  client: Schema.boolean().default(true).description('Build the page client into <stateDir>/client at start.'),
  allowedHosts: Schema.array(Schema.string()).default([]).description('Host header values accepted besides the loopback names.'),
  livePollMs: Schema.natural().default(1000).description('N3: the live preview\'s screen read interval of a followed working worker labelled floor.chat.live=1, in ms; 0 is off for all.'),
})

export async function apply(ctx: Context, config: Config): Promise<void> {
  const log = (line: string): void => { ctx.logger.info('%s', line) }
  let chat: ChatService
  let hub: ApprovalsPort | undefined
  let stateDir: string
  try {
    stateDir = config.stateDir ?? join(ctx.store.stateDir, 'chat')
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const readers = config.readers.map((id): HarnessReader => {
      const reader = readerOf(id)
      if (!reader) throw new Error(`no chat reader for harness ${JSON.stringify(id)}`)
      return reader
    })
    chat = new ChatService({
      hc: hcAdapter(ctx.hc), readers, stateDir, caller: config.caller, log, live: { pollMs: config.livePollMs },
      approvals: config.approvals ? (hooks: ApprovalHooks) => (hub = chatApprovals()(hooks)) : null,
    })
    ctx.effect(() => async () => { await chat.close() }, 'chat service')
    const launches = new ChatLaunches({
      chat, harnesses: readers.map((reader) => reader.harness), forget: (worker) => hub?.forget(worker),
      log: (line) => { ctx.logger.warn('%s', line) },
    })
    ctx.on('floor/worker-launch', (launch, next) => launches.listener(launch, next))
    ctx.on('floor/worker-started', (view) => { void launches.started(view) })
    ctx.on('floor/worker-ended', (view) => { launches.ended(view) })
    ctx.on('floor/worker-usage', (view) => launches.usage(view))
  } catch (error) {
    // Not process.exit: chat is an overlay, and the floor keeps running without it; the launcher reports the row.
    ctx.logger.error('start_failed: %s', error instanceof Error ? error.message : String(error))
    throw error
  }
  ctx.provide('chat', chat)
  if (!config.web) return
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
