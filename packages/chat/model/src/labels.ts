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
  /**
   * N3b: the per-worker opt-in to the live preview. Chat never writes it: a person or a launcher sets it
   * (`hc label <t> floor.chat.live=1`; `floor.chat.live=` removes it). Absent, or any value but 1/on/true/yes: off.
   */
  live: 'floor.chat.live',
} as const

/** Whether a worker's labels opt it into the live preview (`floor.chat.live` is 1, on, true or yes). */
export function liveOptedIn(labels: Readonly<Record<string, string>> | undefined): boolean {
  const value = labels?.[CHAT_LABELS.live]?.trim().toLowerCase()
  return value === '1' || value === 'on' || value === 'true' || value === 'yes'
}

export type ChatLabel = (typeof CHAT_LABELS)[keyof typeof CHAT_LABELS]
