// @factory-floor/chat-reader-grok: grok CLI session logs (JSONL of ACP session/update notifications) decoded into
// the agent journal contract.
import { basename } from 'node:path'
import type { HarnessReader, WorkerProbe } from '@factory-floor/chat-model'
import { freshGrokState, GrokDecoder } from './decoder.ts'
import type { GrokState } from './decoder.ts'

export { freshGrokState, GrokDecoder } from './decoder.ts'
export type { AsstDraft, GrokState, UserDraft } from './decoder.ts'

export const grokReader: HarnessReader<GrokState> = {
  harness: 'grok',
  source: 'grok-updates',
  echoesClientId: false,
  detect: (probe: WorkerProbe) => {
    const argv0 = probe.argv?.[0]
    return (argv0 !== undefined && basename(argv0) === 'grok') || probe.app === 'grok'
  },
  // Binding a grok worker to its updates.jsonl (grok-store.ts in Ovis) is a later task.
  locate: async () => undefined,
  createDecoder: (checkpoint?: GrokState) => new GrokDecoder(checkpoint ?? freshGrokState()),
}
