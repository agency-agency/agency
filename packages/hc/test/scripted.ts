import type { ChannelHandlers, HelloInfo } from '@factory-floor/hc-client'
import type { HcCaller } from '../src/adapter.ts'

const HELLO: HelloInfo = { version: '0.1.22', core: { id: 'c1', name: 'nas' }, methods: ['hello'], features: ['framed'], keeps_running_after_logout: true }

export interface Scripted {
  calls: { method: string; params: Record<string, unknown> | undefined }[]
  answer: (method: string, params: Record<string, unknown> | undefined) => unknown
  stream?: { handlers: ChannelHandlers; closed: number }
}

export function scripted(answer: Scripted['answer']): { connection: HcCaller; script: Scripted } {
  const script: Scripted = { calls: [], answer }
  const connection = {
    call: async (method: string, params?: Record<string, unknown>) => {
      script.calls.push({ method, params })
      const value = script.answer(method, params)
      if (value instanceof Error) throw value
      return value
    },
    hello: async () => HELLO,
    open: async (method: string, params: Record<string, unknown>, handlers: ChannelHandlers) => {
      script.calls.push({ method, params })
      const stream = { handlers, closed: 0 }
      script.stream = stream
      return { result: script.answer(method, params), channel: { close: async () => { stream.closed++ } } }
    },
  } as unknown as HcCaller
  return { connection, script }
}
