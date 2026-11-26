// A stand-in for the floor's `hc` service in the chat plugin's specs: the `call` and `subscribe` that hcAdapter reads,
// a scripted snapshot, and a record of every call. No core, no socket.
import type { HcTerminalLike } from '@factory-floor/chat-model/hc-port'

export interface FakeHcCall { method: string; params: Record<string, unknown> | undefined; options: unknown }
export interface FakeHcHandlers {
  snapshot(terminals: HcTerminalLike[], seq: number): void
  event(event: { type: string; terminal?: string; seq: number; data?: unknown }): void
  lost?(why: string): void
}

export class FakeHcService {
  readonly calls: FakeHcCall[] = []
  readonly handlers = new Set<FakeHcHandlers>()
  subscribes = 0
  unsubscribes = 0
  terminals: HcTerminalLike[]
  /** A method's answer; a thrown error is the call's failure. */
  answer: (method: string, params: Record<string, unknown> | undefined) => unknown = () => ({})

  constructor(terminals: HcTerminalLike[] = []) {
    this.terminals = terminals
  }

  async call(method: string, params?: Record<string, unknown>, options?: unknown): Promise<unknown> {
    this.calls.push({ method, params, options })
    return this.answer(method, params)
  }

  subscribe(handlers: FakeHcHandlers): () => void {
    this.subscribes++
    this.handlers.add(handlers)
    queueMicrotask(() => { if (this.handlers.has(handlers)) handlers.snapshot(this.terminals, 0) })
    return () => {
      if (this.handlers.delete(handlers)) this.unsubscribes++
    }
  }

  /** Sends `event` to every subscriber. */
  emit(event: { type: string; terminal?: string; seq: number; data?: unknown }): void {
    for (const handlers of this.handlers) handlers.event(event)
  }
}

/** One live terminal record as hc's snapshot has it. */
export function terminal(address: string, name: string, extra: Partial<HcTerminalLike> = {}): HcTerminalLike {
  return { address, name, cwd: '/tmp', argv: ['bash'], state: 'live', labels: {}, turn: 0, ...extra }
}
