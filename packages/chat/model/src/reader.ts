// The harness reader contract (plan P3 §3.2, written by C0). One reader per harness (reader-claude, reader-codex,
// reader-dsh, ...); each finds a worker's transcript and decodes it into Tom's journal contract (journal-contract.ts).
import type { JournalDecoder } from './journal-contract.ts'

export type HarnessId = 'claude' | 'codex' | 'dsh' | 'opencode' | 'pi' | 'agy' | 'grok' | (string & {})

/** Where a worker's transcript is. `path` is opened read-only. */
export interface TranscriptRef {
  harness: HarnessId
  path: string
  sessionId: string
  configDir?: string
  cwd?: string
}

/** What the chat service knows of a worker's terminal when it asks a reader. `id` is the hc terminal address. */
export interface WorkerProbe {
  worker: string
  id: string
  pid?: number
  cwd?: string
  argv?: string[]
  /** The OSC 7501 `app` word, when the program reported one. */
  app?: string
  labels?: Record<string, string>
}

/** A launch before `terminal.run`: the floor executor's argv, env and folder for one worker. */
export interface LaunchPlan {
  argv: string[]
  env: Record<string, string>
  cwd: string
}

export interface HarnessReader<State = unknown> {
  readonly harness: HarnessId
  /** Shown in the page header, e.g. 'claude-jsonl'; also the ConversationResponse `source`. */
  readonly source: string
  /** Whether the harness echoes a client-minted send id into its transcript: false for Claude (0 of 93 measured). */
  readonly echoesClientId: boolean
  detect(probe: WorkerProbe): boolean
  /** Adds what the reader needs to find the transcript later (Claude: `--session-id <uuid>`). Never fails a launch. */
  decorateLaunch?(plan: LaunchPlan, opts: { worker: string }): { plan: LaunchPlan; ref?: TranscriptRef }
  /** Read-only: never writes in a harness store. */
  locate(probe: WorkerProbe): Promise<TranscriptRef | undefined>
  /**
   * A decoder over the transcript's bytes, resumed from a checkpoint when given one. `ref` is the transcript it reads,
   * when the caller knows it: a reader names the journal stream from it (Claude: `claude:<session>`, a subagent's own).
   */
  createDecoder(checkpoint?: State, ref?: TranscriptRef): JournalDecoder<State>
  /**
   * N3 (spike): the answer the harness is drawing on its screen now, from hc's `terminal.read` text (the visible screen,
   * never the history), or null. Only the page's live preview reads it: never typed, never stored, never a turn.
   * `previous`: the preview showing now, so text whose head line scrolled off the screen may be read as its rest when
   * it plainly goes on from it (FXR: a shared line, no tool output).
   */
  screenAnswer?(screen: string, opts?: { previous?: string | null }): string | null
  /**
   * FXB: whether the visible screen (hc `terminal.read` text) shows a dialog the harness is drawing, whose default a
   * typed Enter would answer (Claude's permission or question dialog). The send queue reads the screen once before it
   * types into such a worker and refuses the send while this says yes. Absent: nothing is read before a send.
   */
  screenDialog?(screen: string): boolean
}
