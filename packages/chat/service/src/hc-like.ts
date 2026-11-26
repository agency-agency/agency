// hcLikeOf: chat-model's HcLike over the floor's one hc client, @factory-floor/hc-client (orchestrator resolution 15).
// chat-dev --socket and the sandbox end-to-end runs use it on a connection of their own (connectHc). Inside the floor
// the chat plugin adapts ctx.hc instead (hcAdapter, C9), which wraps the same client. Either way chat speaks hc
// through hc-client's framed connection and its followEvents; there is no second hc client.
//
// What hc-client already gives, so this adds nothing: calls fail with HcError {kind, uncertain, hint}; a timeout or a
// line that ended after the write is uncertain; with no core listening a call fails `no_core` and the next one connects
// again; a test process (VITEST, HC_SANDBOX_ROOT, FLOOR_TEST_HC=1) is refused the user's own core
// (`live_core_refused`). followEvents hands a snapshot, then only newer events, and after any gap says `lost`,
// subscribes again with backoff and hands a fresh snapshot.
import type { HcEventLike, HcLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { followEvents, type FollowOptions, type HcConnection, type HcMethod } from '@factory-floor/hc-client'

export interface HcLikeOptions {
  /** for every subscribe: `params` (a label filter for events.subscribe), the silence watchdog, the backoff */
  follow?: FollowOptions
}

export function hcLikeOf(connection: HcConnection, options: HcLikeOptions = {}): HcLike {
  return {
    call: <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T> =>
      connection.call(method as HcMethod, params as never, opts) as Promise<T>,
    subscribe(h) {
      const follower = followEvents(connection, {
        // hc 0.1.22's Terminal record is HcTerminalLike's source (chat-model hc-port.ts was checked against the schema)
        snapshot: (terminals, seq) => h.snapshot(terminals as unknown as HcTerminalLike[], seq),
        // followEvents keeps hc's seq beside the event; chat's StatusModel drops events at or below its snapshot's
        event: (event, seq) => h.event({ ...event, ...(seq !== null ? { seq } : {}) } as HcEventLike),
        lost: (why) => h.lost?.(why),
      }, options.follow)
      return () => follower.stop()
    },
  }
}
