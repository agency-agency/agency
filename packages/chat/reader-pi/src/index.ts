// @factory-floor/chat-reader-pi: pi (the pi coding agent) session transcripts decoded into the agent journal contract.
import { basename } from 'node:path'
import type { HarnessReader, WorkerProbe } from '@factory-floor/chat-model'
import { freshPiState, PiDecoder } from './decoder.ts'
import type { PiState } from './decoder.ts'

export { freshPiState, PiDecoder } from './decoder.ts'
export type { PiState } from './decoder.ts'

const PI_EXECUTABLE = /^pi(?:\.exe|\.[cm]?js)?$/i
/** pi's official npm bundle entry, run by node or bun (Ovis server/pi.ts PI_NPM_ENTRY, loosened to the package dir). */
const PI_NPM_ENTRY = /node_modules[\\/]@earendil-works[\\/]pi-coding-agent[\\/]/

export function isPiArgv(argv: readonly string[]): boolean {
  const argv0 = argv[0]
  if (argv0 === undefined) return false
  const name = basename(argv0)
  if (PI_EXECUTABLE.test(name)) return true
  return /^(?:node|bun)(?:\.exe)?$/i.test(name) && PI_NPM_ENTRY.test(argv[1] ?? '')
}

export const piReader: HarnessReader<PiState> = {
  harness: 'pi',
  source: 'pi-jsonl',
  echoesClientId: false,
  detect: (probe: WorkerProbe) => isPiArgv(probe.argv ?? []) || probe.app === 'pi',
  // Binding a pi worker to its session file is a later task.
  locate: async () => undefined,
  createDecoder: (checkpoint?: PiState) => new PiDecoder(checkpoint ?? freshPiState()),
}
