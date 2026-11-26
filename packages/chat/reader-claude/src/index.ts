// @factory-floor/chat-reader-claude: the Claude Code reader (plan P3 C2). `claudeReader` is the HarnessReader the
// chat service registers; the decoder, binding and launch helpers are exported for the service, tests and tools.
import type { HarnessReader, LaunchPlan, TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'
import { locateClaude, type LocateOptions } from './binding.ts'
import { ClaudeJsonlDecoder, type ClaudeDecoderState } from './decoder.ts'
import { decorateClaudeLaunch, isClaudeArgv0 } from './launch.ts'
import { claudeScreenAnswer, claudeScreenDialog } from './screen.ts'

export * from './binding.ts'
export * from './claude-rules.ts'
export * from './decoder.ts'
export * from './launch.ts'
export * from './metadata-rules.ts'
export * from './peer-rules.ts'
export * from './screen.ts'

/** The OSC 7501 `app` word Claude Code reports. */
export const CLAUDE_APP = 'claude-code'
export const CLAUDE_SOURCE = 'claude-jsonl'

/** The journal stream of a Claude session (a subagent file is `claude:<session>/agent-<id>`). */
export function claudeStream(sessionId: string, agentId?: string): string {
  return agentId ? `claude:${sessionId}/agent-${agentId}` : `claude:${sessionId}`
}

export interface ClaudeReader extends HarnessReader<ClaudeDecoderState> {
  /** As HarnessReader's, plus the transcript the decoder reads (it names the journal stream). */
  createDecoder(checkpoint?: ClaudeDecoderState, ref?: TranscriptRef): ClaudeJsonlDecoder
}

export function createClaudeReader(opts: LocateOptions & { uuid?: () => string } = {}): ClaudeReader {
  return {
    harness: 'claude',
    source: CLAUDE_SOURCE,
    echoesClientId: false,
    detect(probe: WorkerProbe): boolean {
      if (probe.app === CLAUDE_APP) return true
      const argv0 = probe.argv?.[0]
      return isClaudeArgv0(argv0)
    },
    decorateLaunch(plan: LaunchPlan, o: { worker: string }) {
      return decorateClaudeLaunch(plan, { worker: o.worker, ...(opts.uuid ? { uuid: opts.uuid } : {}), ...(opts.home ? { home: opts.home } : {}) })
    },
    locate(probe: WorkerProbe) { return locateClaude(probe, opts) },
    screenAnswer: claudeScreenAnswer,
    screenDialog: claudeScreenDialog,
    createDecoder(checkpoint?: ClaudeDecoderState, ref?: TranscriptRef): ClaudeJsonlDecoder {
      if (checkpoint) return ClaudeJsonlDecoder.resume(checkpoint)
      const agent = ref ? /\/subagents\/(?:workflows\/[^/]+\/)?agent-([^/]+)\.jsonl$/.exec(ref.path)?.[1] : undefined
      return new ClaudeJsonlDecoder(claudeStream(ref?.sessionId ?? 'unbound', agent))
    },
  }
}

/** The default Claude reader (locates under the real home and /proc). */
export const claudeReader: ClaudeReader = createClaudeReader()
