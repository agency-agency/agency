// The readers a ChatService registers by default: Claude Code first, Codex second (plan P3 C2, C3). Those are the two
// harnesses the floor launches; the dsh and opencode readers stay packages of their own (chat-invariants runs them) and
// join this list when the floor launches those harnesses (T7b).
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import { claudeReader } from '@factory-floor/chat-reader-claude'
import { codexReader } from '@factory-floor/chat-reader-codex'

export const defaultReaders: readonly HarnessReader[] = [
  claudeReader as HarnessReader,
  codexReader as HarnessReader,
]

/** The default readers by harness id (`--harness claude|codex`). */
export function readerOf(harness: string): HarnessReader | undefined {
  return defaultReaders.find((r) => r.harness === harness)
}
