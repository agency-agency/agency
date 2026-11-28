import { openEventStream } from '@factory-floor/hc-client'
import type { HcCaller } from '../adapter.ts'
import { portError } from '../port.ts'
import { HcPortError } from '../port.ts'
import { type FacetOptions, facetCall } from './call.ts'

export interface HcDoc {
  value: unknown
  version: number
}

export interface HcDocSetResult {
  version: number
}

export interface HcDocUpdateOptions {
  retries?: number
  on?: string
}

export type HcDocWatchEvent =
  | { type: 'doc'; seq: number | null; name: string; version: number; machine?: string }
  | { type: 'missed'; seq: number }
  | { type: 'closed'; why: string }

export interface HcDocWatch {
  close(): Promise<void>
}

export interface HcDocs {
  get(name: string, on?: string): Promise<HcDoc>
  set(name: string, value: unknown, version: number, on?: string): Promise<HcDocSetResult>
  remove(name: string, version: number, on?: string): Promise<HcDocSetResult>
  update(name: string, change: (value: unknown, version: number) => unknown, options?: HcDocUpdateOptions): Promise<HcDocSetResult>
  watch(names: readonly string[], on: (event: HcDocWatchEvent) => void): Promise<HcDocWatch>
}

export function createHcDocs(connection: HcCaller, options?: FacetOptions): HcDocs {
  const call = facetCall(connection, options)

  async function get(name: string, on?: string): Promise<HcDoc> {
    const result = await call('doc.get', { name, ...(on !== undefined ? { on } : {}) })
    return { value: result.value, version: result.version }
  }

  async function set(name: string, value: unknown, version: number, on?: string): Promise<HcDocSetResult> {
    const result = await call('doc.set', { name, value, version, ...(on !== undefined ? { on } : {}) })
    return { version: result.version }
  }

  async function remove(name: string, version: number, on?: string): Promise<HcDocSetResult> {
    return set(name, null, version, on)
  }

  async function update(name: string, change: (value: unknown, version: number) => unknown, opts: HcDocUpdateOptions = {}): Promise<HcDocSetResult> {
    const { retries = 5, on } = opts
    const maxAttempts = 1 + retries
    let lastError: unknown
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const current = await get(name, on)
      const next = await change(current.value, current.version)
      try {
        return await set(name, next, current.version, on)
      } catch (error) {
        if (error instanceof HcPortError && error.kind === 'conflict' && attempt < maxAttempts - 1) {
          lastError = error
          continue
        }
        throw error
      }
    }
    throw lastError
  }

  async function watch(names: readonly string[], on: (event: HcDocWatchEvent) => void): Promise<HcDocWatch> {
    const refused = options?.gate?.()
    if (refused) throw refused
    let ended = false
    let channel: { close(): Promise<void> } | undefined
    /** The watch is over: `closed` is told once, nothing follows it, and the channel is closed (a no-op on one hc closed). */
    const end = (why: string) => {
      if (ended) return
      ended = true
      void channel?.close().catch(() => {})
      on({ type: 'closed', why })
    }
    let opened: Awaited<ReturnType<typeof openEventStream>>
    try {
      opened = await openEventStream(connection, {
        event: (event, seq) => {
          if (ended || event.type !== 'doc') return
          const data = event.data
          if (data === undefined || typeof data['name'] !== 'string' || typeof data['version'] !== 'number') return
          on({
            type: 'doc',
            seq,
            name: data['name'] as string,
            version: data['version'] as number,
            ...(event.machine !== undefined ? { machine: event.machine } : {}),
          })
        },
        // a bare resync is the stream closing or a line that is not JSON: either way nothing after it can be trusted
        resync: (missed) => {
          if (ended) return
          if (missed !== undefined) on({ type: 'missed', seq: missed.seq })
          else end('the event stream closed')
        },
        tooLong: () => end('event line too long'),
      }, { docs: [...names] })
    } catch (error) {
      throw portError(error, 'events.subscribe')
    }
    channel = opened.channel
    // the stream can end with hc's answer, before the channel is in hand: close it now
    if (ended) void channel.close().catch(() => {})
    return {
      close: async () => {
        if (ended) return
        ended = true
        await opened.channel.close()
      },
    }
  }

  return { get, set, remove, update, watch }
}
