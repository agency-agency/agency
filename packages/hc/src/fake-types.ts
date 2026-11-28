// The shapes and small helpers the fake hc is made of (fake.ts composes them): the option and failure types, the
// 0.1.22 method and feature lists, and the pure helpers its terminal table and its streams share.

import {
  HcPortError,
  HC_PORT_METHODS,
  hcError,
} from './port.ts'
import type {
  HcFirstMessage,
  HcPort,
  HcStatus,
  HcStatusWord,
  HcTemplate,
  HcTerminal,
} from './port.ts'
import type { FakeProgram } from './fake-program.ts'

/** The 36 methods an hc 0.1.22 core lists in its `hello`. */
export const HC_0_1_22_METHODS: readonly string[] = [
  'hello', 'server.status', 'server.stop', 'server.restart', 'terminal.run', 'templates.list', 'terminal.list',
  'terminal.get', 'terminal.kill', 'terminal.rm', 'terminal.keep', 'terminal.label', 'terminal.read',
  'terminal.attach', 'terminal.send', 'terminal.wait', 'terminal.keys', 'terminal.interrupt', 'terminal.put',
  'terminal.put_begin', 'terminal.put_chunk', 'terminal.put_finish', 'terminal.put_abort', 'machine.exec',
  'file.read', 'file.write', 'file.edit', 'doc.get', 'doc.set', 'events.subscribe', 'machine.add', 'machine.list',
  'machine.connect', 'machine.rename', 'machine.rm', 'rpc.discover',
]

export const HC_0_1_22_FEATURES: readonly string[] = [
  'framed', 'attach', 'events', 'status', 'shell', 'resize_notifications', 'automatic_input', 'restart_environment',
  'put_chunks',
]

export interface FakeTemplate extends HcTemplate {
  /** What `run` reports as `first_message`. Default: sent, and typed into the program as `argv[1..]`. */
  firstMessage?: Partial<HcFirstMessage>
}

export type FakeMethod = keyof HcPort

export interface FakeFailure {
  /** An hc `data.kind` (`spawn_failed`, `blocked`, `unavailable`, ...) or `uncertain` (no answer came). */
  kind: string
  message?: string
  hint?: string
  /** How many matching calls fail (default 1). */
  times?: number
  /** Only calls whose arguments pass. */
  when?: (args: readonly unknown[]) => boolean
  /** `uncertain` only: whether the call was carried out before the answer was lost (default true). */
  applied?: boolean
}

export interface FakeHcOptions {
  coreId?: string
  coreName?: string
  version?: string
  /** Milliseconds, for `created_ms`, `status_ms` and `finished_ms`. */
  now?: () => number
  templates?: FakeTemplate[]
  /** Whether a `run` cwd exists; a missing one is `spawn_failed`, as on a real core. Default: every cwd exists. */
  cwdExists?: (cwd: string) => boolean
  size?: { cols: number; rows: number }
}

export interface FakeCall {
  method: FakeMethod
  args: unknown[]
}

export interface FakeStatusOptions {
  kind?: string
  msg?: string
  progress?: number
  app?: string
  title?: string
  /** A child record id (`task-1`); without it the root record changes. */
  id?: string
}

export interface Rec {
  t: HcTerminal
  screen: string[]
  program: FakeProgram | undefined
}

export function clone<T>(value: T): T {
  return structuredClone(value)
}

export function labelsMatch(labels: Record<string, string>, filter: Record<string, string> | undefined): boolean {
  if (!filter) return true
  return Object.entries(filter).every(([key, value]) => labels[key] === value)
}

export function statusRecord(state: HcStatusWord, options: FakeStatusOptions): HcStatus {
  const record: HcStatus = { state }
  if (state === 'blocked' && options.kind !== undefined) record.kind = options.kind
  if (options.msg !== undefined) record.msg = options.msg
  if ((state === 'working' || state === 'blocked') && options.progress !== undefined) record.progress = options.progress
  if (options.app !== undefined) record.app = options.app
  if (options.title !== undefined) record.title = options.title
  return record
}

export function failureError(method: FakeMethod, failure: FakeFailure): HcPortError {
  const hcMethod = HC_PORT_METHODS[method]
  const message = failure.message ?? (failure.kind === 'uncertain' ? `no answer to ${hcMethod}` : `${hcMethod} failed: ${failure.kind}`)
  return hcError(failure.kind, message, {
    method: hcMethod,
    ...(failure.hint === undefined ? {} : { hint: failure.hint }),
  })
}
