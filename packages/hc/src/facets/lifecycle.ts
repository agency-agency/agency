import type { HcCaller } from '../adapter.ts'
import { terminalOf } from '../records.ts'
import { type HcTerminal, hcError } from '../port.ts'
import { type FacetOptions, facetCall } from './call.ts'

/** Maximum raw byte length accepted by `terminal.put` (8 MiB). */
export const MAX_PUT_BYTES = 8 * 1024 * 1024

export interface HcPutResult {
  bytes: number
  path: string
}

export interface HcLifecycle {
  keep(terminal: string, keep: boolean): Promise<HcTerminal>
  put(terminal: string, name: string, data: Uint8Array): Promise<HcPutResult>
}

/** Facet for `terminal.keep` and `terminal.put` over an HcCaller. */
export function createHcLifecycle(connection: HcCaller, options?: FacetOptions): HcLifecycle {
  const call = facetCall(connection, options)

  return {
    async keep(terminal, keep) {
      return terminalOf(await call('terminal.keep', { terminal, keep }))
    },

    async put(terminal, name, data) {
      if (data.byteLength > MAX_PUT_BYTES) {
        throw hcError('invalid_params', `terminal.put payload of ${data.byteLength} bytes exceeds ${MAX_PUT_BYTES}-byte limit`, {
          method: 'terminal.put',
        })
      }
      const encoded = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')
      const result = await call('terminal.put', { terminal, name, data: encoded })
      return { bytes: result.bytes, path: result.path }
    },
  }
}
