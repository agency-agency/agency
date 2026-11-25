// @factory-floor/chat-reader-codex: the Codex rollout reader (plan P3 C3). The decoder is Tom's M4b spike decoder with
// Ovis's rollout rules; the binding is the rollout the terminal's Codex holds open, else the folder's rollout begun
// after that Codex started. Read-only everywhere: nothing here writes in a Codex store (~/.codex or CODEX_HOME).
import type { HarnessReader, TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'
import { isCodexProcess, locateCodex } from './binding.ts'
import { CodexRolloutDecoder } from './decoder.ts'
import type { CodexDecoderState } from './decoder.ts'

export * from './binding.ts'
export * from './decoder.ts'
export * from './rules.ts'
export { withoutMemoryCitations } from './citations.ts'

/** A decoder for one bound rollout, its stream id naming the thread. */
export function codexDecoderFor(ref: Pick<TranscriptRef, 'sessionId'>, checkpoint?: CodexDecoderState): CodexRolloutDecoder {
  return checkpoint ? CodexRolloutDecoder.resume(checkpoint) : new CodexRolloutDecoder(`codex:${ref.sessionId}`)
}

export const codexReader: HarnessReader<CodexDecoderState> = {
  harness: 'codex',
  source: 'codex-rollout',
  // the TUI writes a client_id on its own UserMessage items, but a prompt typed through terminal.send carries none of ours
  echoesClientId: false,
  detect(probe: WorkerProbe): boolean {
    return probe.app === 'codex' || (probe.argv !== undefined && isCodexProcess(probe.argv))
  },
  async locate(probe: WorkerProbe): Promise<TranscriptRef | undefined> {
    const found = await locateCodex(probe)
    return found.kind === 'bound' ? found.ref : undefined
  },
  createDecoder(checkpoint?: CodexDecoderState): CodexRolloutDecoder {
    return checkpoint ? CodexRolloutDecoder.resume(checkpoint) : new CodexRolloutDecoder('codex:unbound')
  },
}
