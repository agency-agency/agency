// The chat plugin's side of the floor's launch seam (orchestrator resolution 17). The executor is not edited: the
// `floor/worker-launch` waterfall is the one seam. Each launch is decorated in place before hc runs the terminal:
// - the harness reader adds `--session-id <uuid>` for Claude, and the approval hub its private `--settings` hook
//   (ChatService.prepareLaunch, which never throws);
// - a recipe whose argv holds `{sessionId}` gets `launch.binding.sessionId`, which the executor fills in
//   (`finishArgv` refuses a launch that reads `{sessionId}` when no listener set one);
// - what the reader learned (session id, transcript path, config dir) goes on `launch.binding`, which the floor keeps
//   on the worker's binding and shows on its WorkerView.
// `floor/worker-started` then binds the worker (ChatService.bind writes the chat labels through `terminal.label`), and
// `floor/worker-ended` forgets the approvals the worker still held, and `floor/worker-usage` reads the tokens its
// transcript says it used (N4).
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { PreparedLaunch, PrepareLaunch } from '@factory-floor/chat'
import type { TranscriptRef } from '@factory-floor/chat-model/reader'
import type { TranscriptUsage } from '@factory-floor/chat-model/usage'
import { defaultConfigDir, transcriptPath } from '@factory-floor/chat-reader-claude'
import type { WorkerLaunch, WorkerView } from '@factory-floor/floor/runtime-types'

/** The argv placeholder the executor fills from `launch.binding.sessionId` after the waterfall. */
export const SESSION_PLACEHOLDER = '{sessionId}'

/** What the launch side needs of ctx.chat. */
export interface ChatLaunchSide {
  prepareLaunch(p: PrepareLaunch): Promise<PreparedLaunch>
  bind(worker: string, ref: TranscriptRef): Promise<void>
  /** The tokens a transcript's model responses used so far; undefined when unknown. Never throws. */
  usage?(ref: TranscriptRef): Promise<TranscriptUsage | undefined>
}

export interface ChatLaunchesOptions {
  chat: ChatLaunchSide
  /** The harness ids the service has readers for (a recipe's `harness` is passed on only when it names one). */
  harnesses: readonly string[]
  /** Forgets what the approval hub holds for a worker. */
  forget?: (worker: string) => void
  log?: (line: string) => void
  uuid?: () => string
  /** The home whose `.claude` is a Claude worker's config dir when its env names no CLAUDE_CONFIG_DIR. */
  home?: string
}

/** Whether argv runs a script under node (`node fake-claude.mjs …`): the agent's own arguments then start at argv[2]. */
export function isNodeWrapper(argv: readonly string[]): boolean {
  const [program, script] = argv
  return program !== undefined && /^node(js)?(\d+)?$/.test(basename(program)) && script !== undefined && !script.startsWith('-')
}

/** A worker's transcript as the floor's WorkerView shows it, when the view has all of it and a reader reads it. */
export function refOfView(view: WorkerView, harnesses: readonly string[]): TranscriptRef | undefined {
  if (!view.sessionId || !view.transcriptPath || !harnesses.includes(view.harness)) return undefined
  return {
    harness: view.harness, path: view.transcriptPath, sessionId: view.sessionId, cwd: view.cwd,
    ...(view.configDir ? { configDir: view.configDir } : {}),
  }
}

/** The floor/worker-* listeners of the chat plugin, over ctx.chat. */
export class ChatLaunches {
  readonly #chat: ChatLaunchSide
  readonly #harnesses: readonly string[]
  readonly #forget: (worker: string) => void
  readonly #log: (line: string) => void
  readonly #uuid: () => string
  readonly #home: string | undefined
  /** The ref each decorated launch got, by worker name, until the worker ends. */
  readonly #refs = new Map<string, TranscriptRef>()

  constructor(opts: ChatLaunchesOptions) {
    this.#chat = opts.chat
    this.#harnesses = opts.harnesses
    this.#forget = opts.forget ?? (() => {})
    this.#log = opts.log ?? (() => {})
    this.#uuid = opts.uuid ?? randomUUID
    this.#home = opts.home
  }

  /**
   * The `floor/worker-launch` listener: decorates `launch` in place, then calls `next`. A failure of its own is logged
   * and the launch goes on undecorated; `next` always runs, since a listener that does not call it vetoes the launch.
   */
  async listener(launch: WorkerLaunch, next: () => Promise<void>): Promise<void> {
    try {
      await this.decorate(launch)
    } catch (error) {
      this.#log(`the launch of ${launch.worker} goes on undecorated: ${message(error)}`)
    } finally {
      await next()
    }
  }

  /**
   * Decorates one launch in place. A recipe that reads `{sessionId}` always leaves with `launch.binding.sessionId`. A
   * resumed launch (the floor set `launch.binding.sessionId` and argv holds `--resume`, as a `rebuilt` standing worker
   * does) keeps its session: no `--session-id` is added, and its transcript is that session's.
   */
  async decorate(launch: WorkerLaunch): Promise<void> {
    const holds = launch.argv.some((arg) => arg.includes(SESSION_PLACEHOLDER))
    const resumed = launch.binding.sessionId !== undefined && resumes(launch.argv) ? launch.binding.sessionId : undefined
    try {
      const harness = this.#harnesses.includes(launch.harness) ? launch.harness : undefined
      const prepared = await this.#chat.prepareLaunch({
        argv: [...launch.argv], cwd: launch.cwd, env: { ...launch.env }, worker: launch.worker,
        ...(harness !== undefined ? { harness } : {}),
        ...(harness !== undefined && isNodeWrapper(launch.argv) ? { argStart: 2 } : {}),
      })
      launch.argv = resumed !== undefined ? withoutAddedSessionId(launch.argv, prepared.argv) : prepared.argv
      launch.env = prepared.env
      let ref = prepared.binding
      if (resumed !== undefined) {
        // the thread the floor resumes is the one to read; a ref the reader made for a session of its own is not
        ref = ref?.sessionId === resumed ? ref : undefined
        if (!ref && harness === 'claude') ref = this.#claudeRef(launch, resumed)
      } else if (holds) {
        // The reader leaves an argv that already names a session alone, so the ref of a `{sessionId}` recipe is ours.
        const sessionId = ref?.sessionId ?? launch.binding.sessionId ?? this.#uuid()
        launch.binding.sessionId = sessionId
        if (!ref && harness === 'claude') ref = this.#claudeRef(launch, sessionId)
      }
      if (ref) {
        launch.binding.sessionId = ref.sessionId
        launch.binding.transcriptPath = ref.path
        if (ref.configDir) launch.binding.configDir = ref.configDir
        this.#refs.set(launch.worker, ref)
      }
    } finally {
      if (holds && launch.binding.sessionId === undefined) launch.binding.sessionId = this.#uuid()
    }
  }

  /** The `floor/worker-started` listener: binds the worker to its transcript. Never throws. */
  async started(view: WorkerView): Promise<void> {
    try {
      const ref = this.#refs.get(view.worker) ?? refOfView(view, this.#harnesses)
      if (ref) await this.#chat.bind(view.worker, ref)
    } catch (error) {
      this.#log(`bind of ${view.worker} failed: ${message(error)}`)
    }
  }

  /** The `floor/worker-ended` listener: drops the worker's ref and the approvals it still held. Never throws. */
  ended(view: WorkerView): void {
    this.#refs.delete(view.worker)
    try { this.#forget(view.worker) } catch (error) { this.#log(`forget of ${view.worker} failed: ${message(error)}`) }
  }

  /**
   * The `floor/worker-usage` listener (N4): the tokens the worker's transcript says its model responses used so far, read
   * from the transcript the launch set on its binding (`refOfView`), or undefined when the view names none a reader reads,
   * so another listener may answer. Never throws.
   */
  async usage(view: WorkerView): Promise<TranscriptUsage | undefined> {
    const ref = refOfView(view, this.#harnesses)
    if (!ref || !this.#chat.usage) return undefined
    try {
      return await this.#chat.usage(ref)
    } catch (error) {
      this.#log(`usage of ${view.worker} not read: ${message(error)}`)
      return undefined
    }
  }

  /** The ref a decorated launch got (tests, the debug log). */
  refOf(worker: string): TranscriptRef | undefined {
    return this.#refs.get(worker)
  }

  #claudeRef(launch: WorkerLaunch, sessionId: string): TranscriptRef {
    const configDir = defaultConfigDir(launch.env, this.#home)
    return { harness: 'claude', path: transcriptPath(configDir, launch.cwd, sessionId), sessionId, configDir, cwd: launch.cwd }
  }
}

/** Whether argv resumes a harness thread (`--resume x`, `--resume=x`, `-r x`), before any `--`. */
export function resumes(argv: readonly string[]): boolean {
  for (const arg of argv) {
    if (arg === '--') return false
    if (arg === '--resume' || arg.startsWith('--resume=') || arg === '-r') return true
  }
  return false
}

/** `after` with a `--session-id <id>` pair that `before` did not hold taken out again. */
function withoutAddedSessionId(before: readonly string[], after: string[]): string[] {
  if (before.includes('--session-id')) return after
  const at = after.indexOf('--session-id')
  return at < 0 ? after : [...after.slice(0, at), ...after.slice(at + 2)]
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
