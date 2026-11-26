// @factory-floor/chat-reader-opencode: the opencode reader. Its decoder reads an exported row stream (NDJSON, one
// session_message row snapshot per line); it never opens opencode's store. Binding a worker to its session (the row
// export and `locate`) is a later task: locate answers undefined until then.
import type { HarnessReader, TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'
import { OpencodeDecoder, freshOpencodeState } from './decoder.ts'
import type { OpencodeState } from './decoder.ts'

export { OpencodeDecoder, freshOpencodeState } from './decoder.ts'
export type { OpencodeRowMark, OpencodeState } from './decoder.ts'

function binaryName(argv0: string | undefined): string | undefined {
  return argv0 === undefined ? undefined : argv0.split('/').pop()
}

export const opencodeReader: HarnessReader<OpencodeState> = {
  harness: 'opencode',
  source: 'opencode-rows',
  echoesClientId: false,
  detect(probe: WorkerProbe): boolean {
    return binaryName(probe.argv?.[0]) === 'opencode' || probe.app === 'opencode'
  },
  async locate(_probe: WorkerProbe): Promise<TranscriptRef | undefined> {
    return undefined
  },
  createDecoder(checkpoint?: OpencodeState): OpencodeDecoder {
    return new OpencodeDecoder(checkpoint ?? freshOpencodeState('opencode:session'))
  },
}
