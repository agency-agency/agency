import type { HcMethod, HcMethods } from '@factory-floor/hc-client'
import { type HcCaller, type HcPortOptions, portError } from '../adapter.ts'

export interface FacetOptions {
  caller?: string
  gate?: HcPortOptions['gate']
}

export type FacetCall = <M extends HcMethod>(method: M, params: HcMethods[M]['params']) => Promise<HcMethods[M]['result']>

/** connection.call behind the gate, with hc-client errors turned into port errors (portError, adapter.ts:149). */
export function facetCall(connection: HcCaller, options: FacetOptions = {}): FacetCall {
  return async function call<M extends HcMethod>(method: M, params: HcMethods[M]['params']): Promise<HcMethods[M]['result']> {
    const refused = options.gate?.()
    if (refused) throw refused
    try {
      return await connection.call(method, params)
    } catch (error) {
      throw portError(error, method)
    }
  }
}
