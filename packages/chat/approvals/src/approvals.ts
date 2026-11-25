// The approvals side of the chat service (plan P3 C5): one ApprovalHub with Claude's adapter, a version check that
// runs the agent's own version flag at most once per cache period, and chat-model's ApprovalCard. ChatService (C7)
// and the Cordis plugin (C9) take one of these by injection. Nothing here throws into a launch.
import { basename } from 'node:path'

import type { ApprovalCard } from '@factory-floor/chat-model/api'
import type { HarnessId, LaunchPlan } from '@factory-floor/chat-model/reader'

import { claudeApprovals } from './claude.ts'
import {
  ApprovalHub,
  heldBody,
  type ApprovalAdapter,
  type ApprovalDecision,
  type CommandEvent,
  type HeldApproval,
  type ToldMode,
  type TurnEvent,
} from './hub.ts'
import { cachedVersionReader } from './version.ts'

/** The chat card of a held request: its title is the agent's own dialog's, its body what the card shows whole. */
export function toApprovalCard(worker: string, held: HeldApproval): ApprovalCard {
  return { id: held.id, worker, tool: held.tool, title: held.title, body: heldBody(held), at: held.at }
}

export interface ChatApprovalsOptions {
  /** the hub's own private folder (made 0700): settings files, launch keys and, when the path fits, hub.sock */
  dir: string
  now?: () => number
  heldMs?: number
  graceMs?: number
  /** where hub.sock goes when its path in `dir` is over 100 bytes ($XDG_RUNTIME_DIR unless set; null: nowhere) */
  runtimeDir?: string | null
  /** what the hook runs before its own arguments ([process.execPath, RELAY_PATH] unless set) */
  relay?: readonly string[]
  /** reads an agent's version from its program and the launch env (`<program> --version`, cached, unless set) */
  version?: (command: string, env: Record<string, string>) => Promise<string | null>
  /** the adapters, by harness id (Claude's unless set) */
  adapters?: readonly ApprovalAdapter[]
  /** a worker's held requests changed: read cards(worker) again */
  onChange?: (worker: string) => void
  /** a turn began or ended, as the agent's hook told (Claude's UserPromptSubmit and Stop) */
  onTurn?: (worker: string, turn: TurnEvent) => void
  /** the agent ran a command, as its hook told (`clear` means a new session: rebind the transcript) */
  onCommand?: (worker: string, command: CommandEvent) => void
  log?: (line: string) => void
}

export interface DecorateOptions {
  worker: string
  /** the harness, when the caller knows it; else argv[argStart - 1]'s basename names it */
  harness?: HarnessId
  /** the agent's version, when the caller knows it; null means unknown (no hook); undefined reads it */
  version?: string | null
  /** where the agent's own arguments start in argv (1 unless set: after the program) */
  argStart?: number
}

export class ChatApprovals {
  readonly hub: ApprovalHub
  private readonly version: (command: string, env: Record<string, string>) => Promise<string | null>
  private readonly log: (line: string) => void

  constructor(private readonly options: ChatApprovalsOptions) {
    this.log = options.log ?? ((line) => console.error(line))
    const changed = (worker: string) => options.onChange?.(worker)
    this.hub = new ApprovalHub(options.dir, options.adapters ?? [claudeApprovals], {
      ...(options.now ? { now: options.now } : {}),
      ...(options.heldMs !== undefined ? { heldMs: options.heldMs } : {}),
      ...(options.graceMs !== undefined ? { graceMs: options.graceMs } : {}),
      ...(options.runtimeDir !== undefined ? { runtimeDir: options.runtimeDir } : {}),
      ...(options.relay ? { relay: options.relay } : {}),
      log: this.log,
      onHeld: changed,
      onSettled: changed,
      onTurn: (worker, _kind, turn) => options.onTurn?.(worker, turn),
      onCommand: (worker, _kind, command) => options.onCommand?.(worker, command),
    })
    this.version = options.version ?? cachedVersionReader()
  }

  /**
   * `plan` with the agent's private hook added (Claude: `--settings <file>` right after the program), or `plan` itself
   * when the harness has no adapter, its version is too old or unknown, or anything fails. Never throws.
   */
  async decorateLaunch(plan: LaunchPlan, opts: DecorateOptions): Promise<LaunchPlan> {
    try {
      const start = opts.argStart ?? 1
      if (start < 1 || start > plan.argv.length) return plan
      const program = plan.argv[start - 1]!
      const kind = opts.harness ?? basename(program)
      if (!this.hub.handles(kind)) return plan
      // a version is read only from the agent's own program: a wrapper (`node fake-claude.mjs`) must say it
      const version = opts.version !== undefined ? opts.version
        : start === 1 && basename(program) === kind ? await this.version(program, plan.env) : null
      const given = plan.argv.slice(start)
      const args = this.hub.launchArgs(kind, opts.worker, given, version)
      // the hub gives a copy of what it left as it was: the caller gets its own plan back
      if (args === undefined || (args.length === given.length && args.every((arg, at) => arg === given[at]))) return plan
      return { ...plan, argv: [...plan.argv.slice(0, start), ...args] }
    } catch (error) {
      this.log(`approvals: launch of ${opts.worker} left undecorated: ${error instanceof Error ? error.message : String(error)}`)
      return plan
    }
  }

  /** The worker's held requests as chat cards, oldest first. */
  cards(worker: string): ApprovalCard[] {
    return this.hub.held(worker).map((held) => toApprovalCard(worker, held))
  }

  /** Answers a held request from its card. False when no such request is held any more (answered, released). */
  answer(worker: string, id: string, decision: ApprovalDecision): boolean {
    return this.hub.settle(worker, id, decision)
  }

  /** hc reports the worker's status leaving `blocked`: requests held longer than the grace go back to the terminal. */
  release(worker: string, reason: string): number {
    return this.hub.release(worker, reason)
  }

  /** The worker ended, closed or is starting another agent: no request of its earlier launch gets a decision. */
  forget(worker: string): void {
    this.hub.forget(worker)
  }

  toldMode(worker: string): ToldMode | null {
    return this.hub.toldMode(worker)
  }

  stop(): void {
    this.hub.stop()
  }
}
