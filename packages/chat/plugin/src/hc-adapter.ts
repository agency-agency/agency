// hcAdapter (plan P3 §3.1, orchestrator resolution 15): the chat track's HcLike over the floor's `hc` service. It adds
// nothing of its own: no second connection, no second subscription, no retry. `ctx.hc.call` is hc-client's call
// (errors are HcError {kind, uncertain, hint}); `ctx.hc.subscribe` is one consumer of the service's one shared stream,
// which already re-subscribes and sends a fresh snapshot after every gap, and ends with the plugin that subscribed.
import type { HcLike } from '@factory-floor/chat-model/hc-port'
import type { HcFeedHandlers, HcService } from '@factory-floor/hc'

/** What the adapter reads of the `hc` service. */
export type HcServiceSurface = Pick<HcService, 'call' | 'subscribe'>

type HcMethodName = Parameters<HcService['call']>[0]

/** The HcLike chat code takes, over `ctx.hc`. Terminals carry `address`, events carry `seq`. */
export function hcAdapter(hc: HcServiceSurface): HcLike {
  return {
    call: <T>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) =>
      hc.call(method as HcMethodName, params as never, opts) as Promise<T>,
    subscribe: (handlers) => hc.subscribe(handlers as unknown as HcFeedHandlers),
  }
}
