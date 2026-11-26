// @factory-floor/chat-reader-agy: the Antigravity (agy) step ledger reader (plan P3 Y3). The decoder is the spike's
// LineDecoder with Ovis's parseAgyTranscript rules. locate() binds nothing yet: finding the session's ledger (Ovis's
// agy-store and its SQLite catalog) is a later task. Read-only: nothing here opens an agy store at all.
import type { HarnessReader, WorkerProbe } from '@factory-floor/chat-model'
import { AgyDecoder, freshAgyState } from './decoder.ts'
import type { AgyState } from './decoder.ts'

export { AgyDecoder, freshAgyState, agyEnvelope, agyStepModel, agySystemText, agyToolInput, agyUserText, normalizeModelKey } from './decoder.ts'
export type { AgyBatch, AgyHeldResult, AgyState, AgyStepModel } from './decoder.ts'

/** The program names an agy worker runs under: the CLI, its numbered side installs, and the app's own name. */
export const AGY_BINARIES: ReadonlySet<string> = new Set(['agy', 'agy2', 'agy3', 'antigravity'])

export const agyReader: HarnessReader<AgyState> = {
  harness: 'agy',
  source: 'agy-ledger',
  // the ledger records the prompt text only; no client-minted id reaches it
  echoesClientId: false,
  detect(probe: WorkerProbe): boolean {
    if (probe.app === 'agy') return true
    const argv0 = probe.argv?.[0]
    if (argv0 === undefined) return false
    return AGY_BINARIES.has(argv0.slice(argv0.lastIndexOf('/') + 1))
  },
  async locate() { return undefined },
  createDecoder(checkpoint?: AgyState): AgyDecoder {
    return new AgyDecoder(checkpoint ?? freshAgyState('agy:session'))
  },
}
