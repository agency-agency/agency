// The hc labels the chat service writes on a bound worker, and the shared read bit.
//
// The readers as landed (reader-claude LABEL_SESSION / LABEL_CONFIG / LABEL_HARNESS, reader-dsh DSH_LABELS, reader-codex
// CODEX_LABELS) read `ff.chat.*`, so that is what the service writes. Orchestrator resolution 16 renames the namespace
// to `floor.chat.*`; that rename belongs to the reconciliation WP (X1) and must move the readers and this file together.
import { SEEN_LABEL } from '@factory-floor/chat-model/api'

export const CHAT_LABELS = {
  harness: 'ff.chat.harness',
  session: 'ff.chat.session',
  config: 'ff.chat.config',
} as const

export { SEEN_LABEL }
