import { EVENT_LINE_BYTES, isRecord, openEventStream, type EventsSubscribeParams, type Terminal } from '@factory-floor/hc-client'
import type { HcCaller } from '../adapter.ts'
import { eventOf, terminalOf } from '../records.ts'
import { portError } from '../port.ts'
import type { HcEventData, HcStreamItem, HcSubscription, HcTerminal } from '../port.ts'
import type { FacetOptions } from './call.ts'

export const HC_NAMED_EVENTS = {
  lost: 'hc/lost',
  restarted: 'hc/restarted',
  keep: 'hc/keep',
  title: 'hc/title',
  labels: 'hc/labels',
  size: 'hc/size',
  foreground: 'hc/foreground',
  doc: 'hc/doc',
} as const

export interface HcExtraEvents {
  /** A kept terminal lost its program and awaits recovery as a shell. @mode emit @param terminal The live terminal record @param data Loss reason and exit details */
  'hc/lost'(terminal: HcTerminal, data: HcEventData['lost']): void
  /** A kept terminal restarted with a fresh shell. @mode emit @param terminal The restarted terminal record */
  'hc/restarted'(terminal: HcTerminal): void
  /** A terminal's keep-alive flag changed. @mode emit @param terminal The updated terminal record @param data New keep state */
  'hc/keep'(terminal: HcTerminal, data: HcEventData['keep']): void
  /** A terminal's title changed. @mode emit @param terminal The updated terminal record @param data New title */
  'hc/title'(terminal: HcTerminal, data: HcEventData['title']): void
  /** A terminal's labels changed. @mode emit @param terminal The updated terminal record @param data Updated labels and optional matching record */
  'hc/labels'(terminal: HcTerminal, data: HcEventData['labels']): void
  /** A terminal's grid size changed. @mode emit @param terminal The updated terminal record @param data New cols and rows */
  'hc/size'(terminal: HcTerminal, data: HcEventData['size']): void
  /** A terminal's foreground process changed. @mode emit @param terminal The updated terminal record @param data Foreground process info or null */
  'hc/foreground'(terminal: HcTerminal, data: HcEventData['foreground']): void
  /** A stored document changed. @mode emit @param data Document name and new version @param machine Remote machine name when forwarded */
  'hc/doc'(data: HcEventData['doc'], machine?: string): void
}

export interface HcFullSubscribeFilter {
  labels?: Record<string, string>
  terminal?: string
  children_of?: string
  docs?: readonly string[]
}

export type HcStream = (filter: HcFullSubscribeFilter, on: (item: HcStreamItem) => void) => Promise<HcSubscription>

/**
 * The one `events.subscribe` reader, behind the gate (the shared feed's `HcPort.subscribe` is this, with the two filters
 * the port takes). Items are held until the subscriber has its snapshot; heartbeats are delivered; a `missed` that
 * brings no snapshot, a line that is not JSON and a line over the limit each end it with one `closed`. A listener that
 * throws goes to `options.onListenerError` (default: rethrown outside the stream, so a spec sees it) and the stream goes on.
 */
export function createHcStream(connection: HcCaller, options: FacetOptions = {}): HcStream {
  const listenerError = options.onListenerError ?? ((error: unknown) => queueMicrotask(() => { throw error }))

  return async function stream(filter: HcFullSubscribeFilter, on: (item: HcStreamItem) => void): Promise<HcSubscription> {
    const refused = options.gate?.()
    if (refused) throw refused

    const params: EventsSubscribeParams = {
      ...(filter.labels !== undefined ? { labels: filter.labels } : {}),
      ...(filter.terminal !== undefined ? { terminal: filter.terminal } : {}),
      ...(filter.children_of !== undefined ? { children_of: filter.children_of } : {}),
      ...(filter.docs !== undefined ? { docs: [...filter.docs] } : {}),
    }

    // Items are held until the subscriber has its snapshot: hc may send a stream's first lines with the reply.
    const held: HcStreamItem[] = []
    let ready = false
    let ended = false
    let unsubscribed = false
    let floor = -1
    let channel: { close(): Promise<void> } | null = null

    const deliver = (item: HcStreamItem) => {
      if (unsubscribed) return
      if (item.type === 'missed') floor = item.seq
      else if (item.type !== 'closed' && item.type !== 'heartbeat' && item.seq <= floor) return
      try {
        on(item)
      } catch (error) {
        listenerError(error)
      }
    }

    const push = (item: HcStreamItem) => {
      if (ended || unsubscribed) return
      if (item.type === 'closed') {
        ended = true
        void channel?.close().catch(() => {})
      }
      if (ready) deliver(item)
      else held.push(item)
    }

    let opened: Awaited<ReturnType<typeof openEventStream>>
    try {
      opened = await openEventStream(connection, {
        event: (event, seq) => {
          if (seq === null) return
          push(eventOf({
            seq,
            type: event.type,
            ...(event.terminal !== undefined ? { terminal: event.terminal } : {}),
            ...(event.machine !== undefined ? { machine: event.machine } : {}),
            data: event.data,
          }))
        },
        heartbeat: (seq) => push({ type: 'heartbeat', seq }),
        resync: (missed) => {
          if (missed) {
            const terminals = missed.terminals.filter(isRecord).map((t) => terminalOf(t as unknown as Terminal))
            push({ type: 'missed', seq: missed.seq, terminals })
          } else {
            push({ type: 'closed', why: 'the event stream closed' })
          }
        },
        tooLong: () => {
          push({ type: 'closed', why: `an event line is over hc's ${EVENT_LINE_BYTES}-byte limit` })
        },
      }, params)
    } catch (error) {
      throw portError(error, 'events.subscribe')
    }

    channel = opened.channel
    if (ended) void channel.close().catch(() => {})
    const { seq, terminals } = opened.result as { seq: number; terminals: Terminal[] }
    floor = seq
    // after the subscriber's own continuation has taken the snapshot: then what came early, in order
    setImmediate(() => {
      ready = true
      for (const item of held.splice(0)) deliver(item)
    })

    return {
      seq,
      terminals: terminals.map(terminalOf),
      close: () => {
        if (unsubscribed) return
        unsubscribed = true
        if (!ended) void channel?.close().catch(() => {})
      },
    }
  }
}
