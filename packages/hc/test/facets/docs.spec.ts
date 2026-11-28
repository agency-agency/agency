import { type ChannelHandlers, EVENT_LINE_BYTES, HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it, vi } from 'vitest'
import type { HcCaller } from '../../src/adapter.ts'
import { createHcDocs } from '../../src/facets/docs.ts'
import { HcPortError } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

describe('createHcDocs', () => {
  describe('get', () => {
    it('calls doc.get and returns value and version', async () => {
      const { connection, script } = scripted(() => ({ value: { title: 'hello' }, version: 3 }))
      const docs = createHcDocs(connection)
      const result = await docs.get('layout')
      expect(result).toEqual({ value: { title: 'hello' }, version: 3 })
      expect(script.calls).toEqual([{ method: 'doc.get', params: { name: 'layout' } }])
    })

    it('passes on parameter when given', async () => {
      const { connection, script } = scripted(() => ({ value: null, version: 0 }))
      const docs = createHcDocs(connection)
      await docs.get('cfg', 'remote-1')
      expect(script.calls[0]).toEqual({ method: 'doc.get', params: { name: 'cfg', on: 'remote-1' } })
    })
  })

  describe('set', () => {
    it('calls doc.set and returns version', async () => {
      const { connection, script } = scripted(() => ({ version: 4 }))
      const docs = createHcDocs(connection)
      const result = await docs.set('layout', { title: 'updated' }, 3)
      expect(result).toEqual({ version: 4 })
      expect(script.calls).toEqual([{ method: 'doc.set', params: { name: 'layout', value: { title: 'updated' }, version: 3 } }])
    })

    it('passes on parameter when given', async () => {
      const { connection, script } = scripted(() => ({ version: 1 }))
      const docs = createHcDocs(connection)
      await docs.set('cfg', 'data', 0, 'remote-1')
      expect(script.calls[0]).toEqual({ method: 'doc.set', params: { name: 'cfg', value: 'data', version: 0, on: 'remote-1' } })
    })
  })

  describe('remove', () => {
    it('calls doc.set with value null', async () => {
      const { connection, script } = scripted(() => ({ version: 5 }))
      const docs = createHcDocs(connection)
      const result = await docs.remove('layout', 4)
      expect(result).toEqual({ version: 5 })
      expect(script.calls).toEqual([{ method: 'doc.set', params: { name: 'layout', value: null, version: 4 } }])
    })
  })

  describe('update', () => {
    it('retries on conflict and succeeds', async () => {
      let attempt = 0
      const { connection } = scripted((method, params) => {
        if (method === 'doc.get') return { value: { count: attempt }, version: attempt + 1 }
        if (method === 'doc.set') {
          attempt++
          if (attempt === 1) return new HcReplyError('conflict', 'version mismatch')
          return { version: 3 }
        }
        return {}
      })
      const docs = createHcDocs(connection)
      const result = await docs.update('counter', (value, _version) => {
        const v = value as { count: number } | null
        return { count: (v?.count ?? 0) + 1 }
      })
      expect(result).toEqual({ version: 3 })
    })

    it('rejects after retries exhausted', async () => {
      const { connection } = scripted((method) => {
        if (method === 'doc.get') return { value: null, version: 1 }
        return new HcReplyError('conflict', 'version mismatch')
      })
      const docs = createHcDocs(connection)
      const error = await docs.update('counter', () => 'x', { retries: 2 }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(HcPortError)
      expect((error as HcPortError).kind).toBe('conflict')
    })

    it('does not retry non-conflict errors', async () => {
      let setCalls = 0
      const { connection } = scripted((method) => {
        if (method === 'doc.get') return { value: null, version: 0 }
        setCalls++
        return new HcReplyError('invalid_params', 'bad value')
      })
      const docs = createHcDocs(connection)
      const error = await docs.update('counter', () => 'x').catch((e: unknown) => e)
      expect(error).toBeInstanceOf(HcPortError)
      expect((error as HcPortError).kind).toBe('invalid_params')
      expect(setCalls).toBe(1)
    })
  })

  describe('watch', () => {
    it('subscribes with doc names and delivers doc events', async () => {
      const events: unknown[] = []
      const { connection, script } = scripted(() => ({ seq: 0, terminals: [] }))
      const docs = createHcDocs(connection)
      const handle = await docs.watch(['layout*'], (event) => events.push(event))

      expect(script.calls).toEqual([{ method: 'events.subscribe', params: { docs: ['layout*'] } }])

      // Simulate a doc event
      const stream = script.stream!
      stream.handlers.onData!(Buffer.from(JSON.stringify({
        method: 'event',
        params: { type: 'doc', seq: 1, data: { name: 'layout.main', version: 2 } },
      }) + '\n'))

      expect(events).toEqual([{ type: 'doc', seq: 1, name: 'layout.main', version: 2 }])

      // Simulate a doc event with machine
      stream.handlers.onData!(Buffer.from(JSON.stringify({
        method: 'event',
        params: { type: 'doc', seq: 2, machine: 'remote-1', data: { name: 'layout.side', version: 1 } },
      }) + '\n'))

      expect(events).toEqual([
        { type: 'doc', seq: 1, name: 'layout.main', version: 2 },
        { type: 'doc', seq: 2, name: 'layout.side', version: 1, machine: 'remote-1' },
      ])

      // Close
      await handle.close()
      expect(stream.closed).toBe(1)
    })

    it('ignores non-doc events', async () => {
      const events: unknown[] = []
      const { connection, script } = scripted(() => ({ seq: 0, terminals: [] }))
      const docs = createHcDocs(connection)
      await docs.watch(['x'], (event) => events.push(event))

      script.stream!.handlers.onData!(Buffer.from(JSON.stringify({
        method: 'event',
        params: { type: 'created', seq: 1, terminal: 't1', data: {} },
      }) + '\n'))

      expect(events).toEqual([])
    })

    it('closes its channel when a line too long arrives before the channel is in hand', async () => {
      const close = vi.fn(async () => {})
      const connection = {
        open: async (_method: string, _params: unknown, handlers: ChannelHandlers) => {
          handlers.onData(new Uint8Array(EVENT_LINE_BYTES + 16).fill(0x61))
          return { result: { seq: 0, terminals: [] }, channel: { close } }
        },
      } as unknown as HcCaller
      const events: unknown[] = []
      const watch = await createHcDocs(connection).watch(['plan'], (event) => { events.push(event) })
      expect(events).toEqual([{ type: 'closed', why: 'event line too long' }])
      expect(close).toHaveBeenCalledTimes(1)
      await watch.close()
      expect(close).toHaveBeenCalledTimes(1)
    })

    it('a line that is not JSON ends the watch: one closed item, its channel closed, nothing delivered after', async () => {
      const events: unknown[] = []
      const { connection, script } = scripted(() => ({ seq: 0, terminals: [] }))
      const handle = await createHcDocs(connection).watch(['plan'], (event) => events.push(event))
      const stream = script.stream!
      stream.handlers.onData(Buffer.from('not json\n'))
      stream.handlers.onData(Buffer.from(JSON.stringify({
        method: 'event',
        params: { type: 'doc', seq: 1, data: { name: 'plan', version: 2 } },
      }) + '\n'))
      stream.handlers.onClose(null)
      expect(events).toEqual([{ type: 'closed', why: 'the event stream closed' }])
      expect(stream.closed).toBe(1)
      await handle.close()
      expect(stream.closed).toBe(1)
    })

    it('close is idempotent when already closed', async () => {
      const { connection, script } = scripted(() => ({ seq: 0, terminals: [] }))
      const docs = createHcDocs(connection)
      const handle = await docs.watch(['x'], () => {})
      await handle.close()
      await handle.close()
      expect(script.stream!.closed).toBe(1)
    })
  })
})
