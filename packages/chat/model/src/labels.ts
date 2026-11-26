// The hc labels chat writes on a bound worker (orchestrator resolution 16): the floor's `floor.*` namespace
// (packages/hc/src/labels.ts), under `floor.chat`. The readers' locate() reads them first; the chat service writes them
// with `terminal.label` when it binds a worker. The shared read bit stays `herdr.seen` (SEEN_LABEL in api.ts), which
// every Herdr client reads.
export const CHAT_LABELS = {
  /** the harness id of the bound reader: claude, codex, dsh, ... */
  harness: 'floor.chat.harness',
  /** the harness's own session or thread id */
  session: 'floor.chat.session',
  /** the harness store the session lives in: CLAUDE_CONFIG_DIR, CODEX_HOME, the dsh store root */
  config: 'floor.chat.config',
} as const

export type ChatLabel = (typeof CHAT_LABELS)[keyof typeof CHAT_LABELS]
