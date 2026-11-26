// What the page consumes and what ChatService implements (plan P3 §3.2, written by C0). Every shape here crosses the
// HTTP API as JSON, so it holds plain data only (test/contract.spec.ts round-trips a ChatSnapshot).
import type { ConversationResponse, ConversationTurn } from './protocol.ts'
import type { HarnessId } from './reader.ts'

/** What the page shows for a worker, derived only from OSC 7501 over hc events (chat-status). */
export type ShownStatus = 'idle' | 'working' | 'done' | 'blocked' | 'unknown' | 'closed'

export interface WorkerCard {
  /** The hc terminal name, falling back to its address; the `<worker>` of `/chat/<worker>`. */
  worker: string
  /** The hc terminal address (`t7`). */
  id: string
  harness?: HarnessId
  title?: string
  cwd?: string
  status: ShownStatus
  blockedKind?: 'permission' | 'question' | 'auth'
  msg?: string
  progress?: number
  turn: number
  /** The turn a person last read (the `herdr.seen` label); null when never. */
  seenTurn: number | null
  unseen: boolean
  /** Whether a transcript is bound to the worker. */
  bound: boolean
  /** The reader's `source`, e.g. 'claude-jsonl'. */
  source?: string
}

export type TurnChange =
  | { verb: 'replace'; turns: ConversationTurn[] }
  | { verb: 'append'; turns: ConversationTurn[] }
  | { verb: 'prepend'; turns: ConversationTurn[] }
  | { verb: 'patch-last'; turn: ConversationTurn }

/**
 * A send's life: never blind-retried; a timeout or a lost connection after the write is `uncertain`. `agent-queued`
 * (C14): the terminal took it while the agent worked and the agent's transcript shows it in the agent's own queue
 * (Claude's queue-operation enqueue); it becomes `delivered` when the prompt enters the conversation.
 */
export type SendState = 'queued' | 'held' | 'sending' | 'accepted' | 'agent-queued' | 'delivered' | 'refused' | 'uncertain'

export interface PendingSend {
  clientId: string
  text: string
  state: SendState
  at: number
  reason?: string
  /** C14: present only for a steer send (sent at once, with no `if: idle`, into a running turn). */
  mode?: 'steer'
}

export interface SendReceipt {
  clientId: string
  state: SendState
  reason?: string
}

export interface ApprovalCard {
  id: string
  worker: string
  tool: string
  title: string
  body: string
  at: number
}

export interface Alert {
  worker: string
  kind: 'blocked' | 'done'
  blockedKind?: string
  at: number
}

export interface ChatSnapshot {
  worker: WorkerCard
  conversation: ConversationResponse
  pending: PendingSend[]
  approvals: ApprovalCard[]
  rev: number
}

export type ChatEvent =
  | { type: 'conversation'; rev: number; change: TurnChange }
  | { type: 'worker'; worker: WorkerCard }
  | { type: 'pending'; pending: PendingSend[] }
  | { type: 'approvals'; approvals: ApprovalCard[] }
  | { type: 'alert'; alert: Alert }
  | { type: 'gone' }

/**
 * The index's stream (GET /chat/api/events, plan P3 C13): every card first (`workers`, again after any reconnect of hc),
 * then each card that changed, and a worker whose terminal is gone.
 */
export type WorkersEvent =
  | { type: 'workers'; workers: WorkerCard[] }
  | { type: 'worker'; worker: WorkerCard }
  | { type: 'gone'; worker: string }

export interface ChatApi {
  workers(): WorkerCard[]
  /** `before` is the opaque paging cursor of a previous answer (ConversationResponse.cursor). */
  snapshot(worker: string, opts?: { before?: string; limit?: number }): Promise<ChatSnapshot>
  /** Returns the unsubscribe. */
  follow(worker: string, onEvent: (e: ChatEvent) => void): () => void
  send(worker: string, req: { text: string; clientId: string; mode?: 'auto' | 'steer' }): Promise<SendReceipt>
  interrupt(worker: string): Promise<void>
  /**
   * C14: takes back a send that was never typed (`queued` or `held`). False when it was already sent, settled or is
   * unknown. Optional: without it the page's Cancel answers 503.
   */
  cancel?(worker: string, clientId: string): Promise<boolean>
  answer(worker: string, approvalId: string, decision: 'allow' | 'deny'): Promise<void>
  markSeen(worker: string): Promise<void>
  /** Every worker's card, then each change (C13). Optional: without it the index polls `workers()`. Returns the unsubscribe. */
  followWorkers?(onEvent: (e: WorkersEvent) => void): () => void
}

export const CHAT_MESSAGE_MAX = 20_000, TOOL_OUTPUT_CHARS = 4_000, TRANSCRIPT_WINDOW_BYTES = 16 * 1024 * 1024,
  PAGE_PROMPTS = 50, MAX_TURNS = 100, SEEN_LABEL = 'herdr.seen', CHAT_CALLER = 'floor:chat'
