// @factory-floor/chat-reader-dsh: the dsh session log v4 reader (plan P3 C3). The decoder is Tom's M4b spike decoder
// with Ovis's fail-closed projectDsh rules; the binding is Ovis's held-lock rule over procfs. Read-only everywhere:
// nothing here writes in a dsh store (~/.dsh or DSH_HOME).
import { join } from 'node:path'
import type { HarnessReader, TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'
import { DshLogDecoder } from './decoder.ts'
import type { DshDecoderState } from './decoder.ts'
import { jobProcessesBelow, processArgv, processEnviron } from './proc.ts'
import { DshNotStarted, DshTranscriptUnavailable, dshSessionsDirectory, findDshSession, isDshProcess, resolveDshTranscript } from './store.ts'
import type { DshProcess, DshTranscript } from './store.ts'

export * from './decoder.ts'
export * from './store.ts'
export { KNOWN_DSH } from './known.ts'

/** The labels a bound dsh worker carries (written by the chat service through hc, never by the reader). */
export const DSH_LABELS = { session: 'ff.chat.session', config: 'ff.chat.config' } as const

/** What a locate found, with the reason when it found nothing (for the page header and the service log). */
export type DshLocate =
  | { kind: 'bound'; transcript: DshTranscript; ref: TranscriptRef }
  | { kind: 'not-started' }
  | { kind: 'unavailable'; reason: string }

function refOf(t: DshTranscript, cwd?: string): TranscriptRef {
  // configDir is the store root (DSH_HOME or ~/.dsh), the sessions folder's parent
  return { harness: 'dsh', path: t.path, sessionId: t.sessionId, configDir: join(t.root, '..'), ...(cwd ? { cwd } : {}) }
}

/** The dsh processes of a terminal: hc's foreground process, then those below it in its job (dsh-tui shims). */
export async function dshCandidates(probe: WorkerProbe): Promise<DshProcess[]> {
  if (!probe.pid) return []
  const head: DshProcess = { pid: probe.pid, argv: probe.argv ?? (await processArgv(probe.pid)) ?? [] }
  const below = (await jobProcessesBelow(probe.pid)) ?? []
  return [head, ...below.map(({ pid, argv }) => ({ pid, argv }))]
}

/**
 * Find a worker's dsh log. First the binding labels (a session id fixed earlier, with the store root when it is not
 * the process's own), then the session lock the dsh process holds open. Never guesses from modification times.
 */
export async function locateDsh(probe: WorkerProbe): Promise<DshLocate> {
  const session = probe.labels?.[DSH_LABELS.session]
  if (session) {
    const config = probe.labels?.[DSH_LABELS.config]
    let sessions: string | null = config ? join(config, 'sessions') : null
    if (sessions === null && probe.pid) sessions = dshSessionsDirectory((await processEnviron(probe.pid)) ?? [])
    if (sessions === null && process.env.HOME) sessions = dshSessionsDirectory([`HOME=${process.env.HOME}`, ...(process.env.DSH_HOME ? [`DSH_HOME=${process.env.DSH_HOME}`] : [])])
    const found = sessions === null ? null : await findDshSession(sessions, session)
    if (found) return { kind: 'bound', transcript: found, ref: refOf(found, probe.cwd) }
    return { kind: 'unavailable', reason: 'labelled session not in the store' }
  }
  try {
    const transcript = await resolveDshTranscript(await dshCandidates(probe))
    return { kind: 'bound', transcript, ref: refOf(transcript, probe.cwd) }
  } catch (error) {
    if (error instanceof DshNotStarted) return { kind: 'not-started' }
    if (error instanceof DshTranscriptUnavailable) return { kind: 'unavailable', reason: error.reason }
    return { kind: 'unavailable', reason: 'probe failed' }
  }
}

/** A decoder for one bound log: its stream id names the session, and a header naming another session is refused. */
export function dshDecoderFor(ref: Pick<TranscriptRef, 'sessionId'>, checkpoint?: DshDecoderState): DshLogDecoder {
  return checkpoint ? DshLogDecoder.resume(checkpoint) : new DshLogDecoder(`dsh:${ref.sessionId}`, undefined, { expectedSession: ref.sessionId })
}

export const dshReader: HarnessReader<DshDecoderState> = {
  harness: 'dsh',
  source: 'dsh-v4',
  // dsh echoes a client id only for prompts sent through its session/prompt RPC; the floor types into the TUI
  echoesClientId: false,
  detect(probe: WorkerProbe): boolean {
    return probe.app === 'dsh' || probe.app === 'dsh-tui' || (probe.argv !== undefined && isDshProcess(probe.argv))
  },
  async locate(probe: WorkerProbe): Promise<TranscriptRef | undefined> {
    const found = await locateDsh(probe)
    return found.kind === 'bound' ? found.ref : undefined
  },
  createDecoder(checkpoint?: DshDecoderState): DshLogDecoder {
    return checkpoint ? DshLogDecoder.resume(checkpoint) : new DshLogDecoder('dsh:unbound')
  },
}
