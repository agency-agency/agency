import type { HcMethod, HcMethods } from '@factory-floor/hc-client'
import type { HcCaller, HcPortOptions } from '../adapter.ts'
import { portError } from '../port.ts'

export interface FacetOptions {
  caller?: string
  gate?: HcPortOptions['gate']
  /** A stream listener threw; see HcPortOptions. */
  onListenerError?: HcPortOptions['onListenerError']
}

export type FacetCall = <M extends HcMethod>(method: M, params: HcMethods[M]['params']) => Promise<HcMethods[M]['result']>

/** connection.call behind the gate, with hc-client errors turned into port errors (port.ts portError). */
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
