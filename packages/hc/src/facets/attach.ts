// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/attach-session.ts
// Changed: typed attach wrapper returning HcAttachment over Channel without xterm, focus-report, or cursor-mode parsing, and without resize notifications.

import type { Display, HcMethods } from '@factory-floor/hc-client'
import type { HcCaller } from '../adapter.ts'
import { portError } from '../port.ts'
import { hcError } from '../port.ts'
import type { FacetOptions } from './call.ts'

export interface HcAttachOptions {
  cols: number
  rows: number
  history?: number
  observe?: boolean
  resumed?: boolean
  display?: Display
}

export interface HcAttachHandlers {
  onData(bytes: Uint8Array): void
  onClose(exitCode: number | null): void
}

export interface HcAttachment {
  readonly automaticInput: boolean
  write(data: Uint8Array | string): void
  writeAutomatic(data: Uint8Array | string): void
  resize(cols: number, rows: number): void
  focus(on: boolean): void
  close(): Promise<void>
}

export type HcAttach = (terminal: string, opts: HcAttachOptions, handlers: HcAttachHandlers) => Promise<HcAttachment>

export function createHcAttach(connection: HcCaller, options?: FacetOptions): HcAttach {
  return async function attach(terminal: string, opts: HcAttachOptions, handlers: HcAttachHandlers): Promise<HcAttachment> {
    const refused = options?.gate?.()
    if (refused) throw refused

    const params: HcMethods['terminal.attach']['params'] = {
      terminal,
      cols: opts.cols,
      rows: opts.rows,
      ...(options?.caller !== undefined ? { caller: options.caller } : {}),
      ...(opts.history !== undefined ? { history: opts.history } : {}),
      ...(opts.observe !== undefined ? { observe: opts.observe } : {}),
      ...(opts.resumed !== undefined ? { resumed: opts.resumed } : {}),
      ...(opts.display !== undefined ? { display: opts.display } : {}),
    }

    let ended = false

    let opened: Awaited<ReturnType<HcCaller['open']>>
    try {
      opened = await connection.open('terminal.attach', params as HcMethods['terminal.attach']['params'], {
        onData: (payload: Uint8Array) => {
          handlers.onData(payload)
        },
        onClose: (reason: Record<string, unknown> | null) => {
          if (ended) return
          ended = true
          const exitCode = typeof reason?.['exit_code'] === 'number' ? reason['exit_code'] : null
          handlers.onClose(exitCode)
        },
      })
    } catch (error) {
      throw portError(error, 'terminal.attach')
    }

    const { channel } = opened

    const observing = opts.observe === true

    const observerError = () => hcError('invalid_params', 'an observer cannot write or resize', { method: 'terminal.attach' })

    return {
      get automaticInput() {
        return channel.automaticInput
      },
      write(data: Uint8Array | string) {
        if (observing) throw observerError()
        channel.write(data)
      },
      writeAutomatic(data: Uint8Array | string) {
        if (observing) throw observerError()
        channel.writeAutomatic(data)
      },
      resize(cols: number, rows: number) {
        if (observing) throw observerError()
        channel.resize(cols, rows)
      },
      focus(on: boolean) {
        channel.focus(on)
      },
      close() {
        return channel.close()
      },
    }
  }
}
