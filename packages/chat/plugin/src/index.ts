// The `chat` Cordis plugin (plan P3 C9; orchestrator resolutions 15-17), headless since T7b. It builds one ChatService
// over the floor's `hc` service and provides it as `ctx.chat`:
// - hc: `hcAdapter(ctx.hc)`, the one shared stream and the service's own calls; no second connection (resolution 15);
// - state: `<store state dir>/chat` and the approval hub in `<that>/approvals`;
// - readers: Claude Code, then Codex, each reading its harness's own transcript and writing nothing;
// - launch: `floor/worker-launch` decorates each worker launch, `floor/worker-started` binds its transcript (the
//   `floor.chat.*` labels through `terminal.label`), `floor/worker-ended` forgets its held approvals (resolution 17);
// - usage: `floor/worker-usage` answers the tokens a worker's transcript says it used (N4: a workflow budget's charge);
// - commands: `chat.ls` and `chat.read` on the core's command table (`commands.ts`).
// It imports no web page and no web server: the page is the separate plugin `@factory-floor/chat-plugin/web`, a row
// that is off in the bundle. A row names this one `@factory-floor/chat-plugin` (bundle `@factory-floor/bundle-chat`).
// A function plugin: named exports only, no default export (a default next to them makes the Loader drop `inject`).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { ChatService, readerOf, type ApprovalHooks, type ApprovalsPort } from '@factory-floor/chat'
import { chatApprovals } from '@factory-floor/chat/approvals'
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import type {} from '@factory-floor/floor'
import type {} from '@factory-floor/hc/service'
import type {} from '@factory-floor/store/plugin'
import type {} from '@agency/commands'
import { registerChatCommands } from './commands.ts'
import { hcAdapter } from './hc-adapter.ts'
import { ChatLaunches } from './launch.ts'

export { hcAdapter, type HcServiceSurface } from './hc-adapter.ts'
export { commandErrorOf, READ_PROMPTS, registerChatCommands } from './commands.ts'
export { ChatLaunches, isNodeWrapper, refOfView, SESSION_PLACEHOLDER, type ChatLaunchesOptions, type ChatLaunchSide } from './launch.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The chat API over hc (plan P3 §3.3): ChatApi plus prepareLaunch and bind. */
    chat: ChatService
  }
}

export const name = 'chat'
export const inject = ['hc', 'store', 'commands']

export interface Config {
  /** The chat state folder; default `<store state dir>/chat`. */
  stateDir?: string
  /** The harness readers, by id, tried in this order. */
  readers: string[]
  /** Whether Claude workers get the private per-launch approval hook (`--settings`, Claude 2.1.286 or newer). */
  approvals: boolean
  /** hc's ledger name for chat sends and label writes. */
  caller: string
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
  readers: Schema.array(Schema.string()).default(['claude', 'codex']).description('The harness readers, by id, in the order tried.'),
  approvals: Schema.boolean().default(true).description('The private per-launch approval hook for Claude workers.'),
  caller: Schema.string().default('floor:chat').description('hc\'s ledger name for chat sends and label writes.'),
  livePollMs: Schema.natural().default(1000).description('N3: the live preview\'s screen read interval of a followed working worker labelled floor.chat.live=1, in ms; 0 is off for all.'),
})

export function apply(ctx: Context, config: Config): void {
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
  registerChatCommands(ctx, chat)
}
