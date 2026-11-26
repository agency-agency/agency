// @factory-floor/chat-reader-opencode: the opencode reader. Its decoder reads a row stream (NDJSON, one session row
// snapshot per line). The binding (store.ts) finds a worker's session in opencode's SQLite store, read-only, and keeps an
// export of its rows in that shape outside the store: the file the chat follower tails.
import { existsSync } from 'node:fs'
import { CHAT_LABELS } from '@factory-floor/chat-model/labels'
import type { HarnessReader, TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'
import { OpencodeDecoder, freshOpencodeState } from './decoder.ts'
import type { OpencodeState } from './decoder.ts'
import {
  findOpencodeSession, opencodeConfigOf, opencodeDatabaseOf, opencodeDatabasePath, opencodeExportFor, openOpencodeStore,
  processEnv, processStartMs,
} from './store.ts'

export { OpencodeDecoder, freshOpencodeState } from './decoder.ts'
export type { OpencodeRowMark, OpencodeState } from './decoder.ts'
export * from './store.ts'

/** A session created this long before the process's start time (procfs is ±1 s) still counts as its own. */
const START_SLACK_MS = 5000

function binaryName(argv0: string | undefined): string | undefined {
  return argv0 === undefined ? undefined : argv0.split('/').pop()
}

/**
 * Find a worker's opencode session: the floor.chat.session and floor.chat.config labels first (a binding made
 * earlier), else the store the process's environment names and the top-level session it opened in its folder since it
 * started. Then the session's export (started on first use). undefined when there is no store or no session yet.
 */
export async function locateOpencode(probe: WorkerProbe): Promise<TranscriptRef | undefined> {
  const labelled = probe.labels?.[CHAT_LABELS.session]
  const config = probe.labels?.[CHAT_LABELS.config]
  let db: string | null = config ? opencodeDatabaseOf(config) : null
  if (db === null && probe.pid) {
    const env = await processEnv(probe.pid)
    if (env !== null) db = opencodeDatabasePath(env)
  }
  if (db === null || !existsSync(db)) return undefined
  let session: string | null = labelled ?? null
  if (session === null) {
    if (!probe.pid) return undefined
    const started = await processStartMs(probe.pid)
    if (started === null) return undefined
    const store = openOpencodeStore(db)
    try { session = findOpencodeSession(store, probe.cwd, started - START_SLACK_MS) } finally { store.close() }
  }
  if (session === null) return undefined
  const pid = probe.pid
  const exported = opencodeExportFor(db, session, pid ? { alive: () => existsSync(`/proc/${pid}`) } : {})
  return { harness: 'opencode', path: exported.file, sessionId: session, configDir: opencodeConfigOf(db), ...(probe.cwd ? { cwd: probe.cwd } : {}) }
}

export const opencodeReader: HarnessReader<OpencodeState> = {
  harness: 'opencode',
  source: 'opencode-rows',
  echoesClientId: false,
  detect(probe: WorkerProbe): boolean {
    return binaryName(probe.argv?.[0]) === 'opencode' || binaryName(probe.argv?.[0]) === '.opencode-wrapped' || probe.app === 'opencode'
  },
  locate(probe: WorkerProbe): Promise<TranscriptRef | undefined> {
    return locateOpencode(probe)
  },
  createDecoder(checkpoint?: OpencodeState): OpencodeDecoder {
    return new OpencodeDecoder(checkpoint ?? freshOpencodeState('opencode:session'))
  },
}
