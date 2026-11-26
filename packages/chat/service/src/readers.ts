// The readers a ChatService registers by default: Claude Code, Codex and dsh (plan P3 C2, C3).
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import { claudeReader } from '@factory-floor/chat-reader-claude'
import { codexReader } from '@factory-floor/chat-reader-codex'
import { dshReader } from '@factory-floor/chat-reader-dsh'

export const defaultReaders: readonly HarnessReader[] = [
  claudeReader as HarnessReader,
  codexReader as HarnessReader,
  dshReader as HarnessReader,
]

/** The default readers by harness id (`--harness claude|codex|dsh`). */
export function readerOf(harness: string): HarnessReader | undefined {
  return defaultReaders.find((r) => r.harness === harness)
}
