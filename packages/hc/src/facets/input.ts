import type { HcCaller } from '../adapter.ts'
import { hcError } from '../port.ts'
import { type FacetOptions, facetCall } from './call.ts'

export type HcInterruptOutcome = 'stopped' | 'exited' | 'still_working' | 'unknown'

export interface HcKeysResult {
  turn: number
  status?: string
}

export interface HcInterruptResult {
  key: string
  outcome: HcInterruptOutcome
}

export interface HcInput {
  keys(terminal: string, keys: readonly string[]): Promise<HcKeysResult>
  interrupt(terminal: string, timeoutS?: number): Promise<HcInterruptResult>
}

export function createHcInput(connection: HcCaller, options?: FacetOptions): HcInput {
  const call = facetCall(connection, options)
  const caller = options?.caller !== undefined ? { caller: options.caller } : {}

  return {
    async keys(terminal, keys) {
      if (keys.length === 0) {
        throw hcError('invalid_params', 'keys must not be empty', { method: 'terminal.keys' })
      }
      const result = await call('terminal.keys', { terminal, keys: [...keys], ...caller })
      return {
        turn: result.turn,
        ...(result.status != null ? { status: result.status } : {}),
      }
    },
    async interrupt(terminal, timeoutS) {
      const result = await call('terminal.interrupt', {
        terminal,
        ...(timeoutS !== undefined ? { timeout: timeoutS } : {}),
      })
      return {
        key: result.key,
        outcome: result.outcome as HcInterruptOutcome,
      }
    },
  }
}
