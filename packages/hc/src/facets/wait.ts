import type { WaitResult } from '@factory-floor/hc-client'
import type { HcCaller } from '../adapter.ts'
import type { HcWaitResult } from '../port.ts'
import { type FacetOptions, facetCall } from './call.ts'

export interface HcWaitFull extends HcWaitResult {
  children: HcWaitFull[]
  from: string | null
}

export interface HcScreenRead {
  text: string
  complete: boolean
  how: string
  why?: string
}

export interface HcWaits {
  wait(terminal: string, opts?: { timeoutS?: number; output?: string }): Promise<HcWaitFull>
  children(parent: string | undefined, mode: 'any' | 'all', timeoutS?: number): Promise<HcWaitFull>
  screen(terminal: string, lines?: number): Promise<HcScreenRead>
}

export function waitFullOf(wait: WaitResult): HcWaitFull {
  return {
    terminal: wait.terminal,
    ended: wait.ended,
    reason: wait.reason,
    status: wait.status ?? null,
    exit_code: wait.exit_code ?? null,
    signal: wait.signal ?? null,
    turn: wait.turn,
    children: (wait.children ?? []).map(waitFullOf),
    from: wait.from ?? null,
  }
}

export function createHcWaits(connection: HcCaller, options?: FacetOptions): HcWaits {
  const call = facetCall(connection, options)
  return {
    async wait(terminal, opts = {}) {
      const result = await call('terminal.wait', {
        terminal,
        ...(options?.caller !== undefined ? { caller: options.caller } : {}),
        ...(opts.timeoutS !== undefined ? { timeout: opts.timeoutS } : {}),
        ...(opts.output !== undefined ? { output: opts.output } : {}),
      })
      return waitFullOf(result)
    },
    async children(parent, mode, timeoutS?) {
      const result = await call('terminal.wait', {
        children: mode,
        ...(parent !== undefined ? { terminal: parent } : {}),
        ...(options?.caller !== undefined ? { caller: options.caller } : {}),
        ...(timeoutS !== undefined ? { timeout: timeoutS } : {}),
      })
      return waitFullOf(result)
    },
    async screen(terminal, lines?) {
      const result = await call('terminal.read', {
        terminal,
        ...(options?.caller !== undefined ? { caller: options.caller } : {}),
        ...(lines !== undefined ? { lines } : {}),
      })
      return {
        text: result.text,
        complete: result.complete,
        how: result.how,
        ...(result.why != null ? { why: result.why } : {}),
      }
    },
  }
}
