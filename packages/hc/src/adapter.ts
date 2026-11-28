/**
 * The HcPort over `@factory-floor/hc-client` (plan P2 F11): each port method is one hc call on an HcConnection, with
 * that client's per-method timeouts. hc's records become the port's in records.ts, and `subscribe` is the one event
 * reader of facets/stream.ts. Errors become the port's typed errors by hc's `data.kind` (port.ts portError);
 * a call whose answer never came (a timeout, the line ending after the write) is `HcUncertain` and is never retried here: a send or a run may have happened, and only evidence says whether.
 * @module @factory-floor/hc/adapter
 */

import type { HcConnection } from '@factory-floor/hc-client'
import { facetCall } from './facets/call.ts'
import { createHcStream } from './facets/stream.ts'
import { type HcPort, HcPortError, portError } from './port.ts'
import { helloOf, terminalOf, waitOf, sendOf, templateOf } from './records.ts'

/** What the port needs of a connection: HcConnection, or a stand-in in specs. */
export type HcCaller = Pick<HcConnection, 'call' | 'hello' | 'open'>

export interface HcPortOptions {
  /**
   * hc's `caller` on every call that takes one (run, get, wait, send, kill, rm, read). One stable caller per actor
   * makes a send followed by a wait follow that actor's turn (hc-sandbox spike). Plan §2.6: `floor:<master id>`.
   */
  caller?: string
  /** Asked before every call: an error here refuses the call unsent (the service's compatibility gate). */
  gate?: () => HcPortError | undefined
  /**
   * A subscribe listener threw. The default rethrows it outside the stream (as FakeHc does), so a spec sees it; the
   * service logs it instead. Either way the stream goes on: one consumer's bug never ends the line.
   */
  onListenerError?: (error: unknown) => void
}

// ---- the port -----------------------------------------------------------------------------------------------------

/**
 * HcPort over an HcConnection: one hc call per method, errors as the port's (port.ts portError), `subscribe` the one
 * event reader (facets/stream.ts).
 * @param connection what the port calls through: an HcConnection, or a stand-in in specs
 * @param options the hc `caller` every call names, the gate that refuses calls unsent, and where a throwing subscribe listener goes
 * @returns a port; it keeps no state of its own
 */
export function createHcPort(connection: HcCaller, options: HcPortOptions = {}): HcPort {
  const caller = options.caller !== undefined ? { caller: options.caller } : {}
  const listenerError = options.onListenerError ?? ((error: unknown) => queueMicrotask(() => { throw error }))

  const call = facetCall(connection, options)
  const subscribe = createHcStream(connection, options)

  return {
    async hello() {
      const refused = options.gate?.()
      if (refused) throw refused
      try {
        return helloOf(await connection.hello())
      } catch (error) {
        throw portError(error, 'hello')
      }
    },
    async run(request) {
      const { argv, cwd, env, labels, name, outlive_parent, no_parent, no_notify, keep, rm, on } = request
      const result = await call('terminal.run', {
        argv, cwd, env, labels, name, outlive_parent, no_parent, no_notify, ...caller,
        ...(keep !== undefined ? { keep } : {}),
        ...(rm !== undefined ? { rm } : {}),
        ...(on !== undefined ? { on } : {}),
      })
      return terminalOf(result)
    },
    async get(terminal) {
      try {
        return terminalOf(await call('terminal.get', { terminal, ...caller }))
      } catch (error) {
        if (error instanceof HcPortError && error.kind === 'not_found') return undefined
        throw error
      }
    },
    async list(query) {
      const result = await call('terminal.list', {
        ...(query.labels !== undefined ? { labels: query.labels } : {}),
        ...(query.all !== undefined ? { all: query.all } : {}),
      })
      return result.terminals.map(terminalOf)
    },
    async wait(terminal, timeoutS) {
      return waitOf(await call('terminal.wait', { terminal, timeout: timeoutS, ...caller }))
    },
    async send(terminal, text, sendOptions = {}) {
      return sendOf(await call('terminal.send', {
        terminal, text, ...caller,
        ...(sendOptions.if !== undefined ? { if: sendOptions.if } : {}),
        ...(sendOptions.force !== undefined ? { force: sendOptions.force } : {}),
        ...(sendOptions.wait !== undefined ? { wait: sendOptions.wait } : {}),
        ...(sendOptions.timeout !== undefined ? { timeout: sendOptions.timeout } : {}),
      }))
    },
    async kill(terminal) {
      return terminalOf(await call('terminal.kill', { terminal, ...caller }))
    },
    async rm(terminal) {
      // hc answers `{removed: "<address>"}` (measured); the port says nothing more than that it is gone
      await call('terminal.rm', { terminal, ...caller })
    },
    async read(terminal, lines) {
      const result = await call('terminal.read', { terminal, ...caller, ...(lines !== undefined ? { lines } : {}) })
      return result.text
    },
    async label(terminal, labels) {
      await call('terminal.label', { terminal, labels })
    },
    subscribe,
    async templates() {
      const result = await call('templates.list', {})
      return result.templates.map(templateOf)
    },
  }
}
