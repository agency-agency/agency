/**
 * hc's records (the generated `hc-api.generated.ts` types) as the port's records (port.ts): what adapter.ts and the
 * facets convert every answer and event with. A schema field that no longer fits the port fails the typecheck here.
 * @module @factory-floor/hc/records
 */

import {
  type FirstMessage,
  type HelloInfo,
  HC_GENERATION,
  isRecord,
  type SendResult,
  type Status,
  type TemplateInfo,
  type Terminal,
  type WaitResult,
} from '@factory-floor/hc-client'
import type { HcEvent, HcFirstMessage, HcHello, HcSendResult, HcStatus, HcTemplate, HcTerminal, HcWaitResult } from './port.ts'

/** One OSC 7501 record as the port types it. */
export function statusOf(status: Status): HcStatus {
  return status
}

/** hc's Terminal (or RunResult) as the port's HcTerminal: the fields hc may leave out are given their empty value. */
export function terminalOf(t: Terminal): HcTerminal {
  const { first_message: first, records, ...rest } = t
  return {
    ...rest,
    state: t.state === 'finished' ? 'finished' : 'live',
    exit_code: t.exit_code ?? null,
    signal: t.signal ?? null,
    labels: t.labels ?? {},
    status: t.status ? statusOf(t.status) : null,
    status_ms: t.status_ms ?? null,
    turn: t.turn ?? 0,
    reported: t.reported ?? false,
    ...(records !== undefined ? { records: Object.fromEntries(Object.entries(records).map(([id, s]) => [id, statusOf(s)])) } : {}),
    ...(first !== undefined ? { first_message: first === null ? null : firstMessageOf(first) } : {}),
  }
}

/** A template launch's `first_message`, with the fields hc may leave out as null. */
export function firstMessageOf(first: FirstMessage): HcFirstMessage {
  return { sent: first.sent, started: first.started ?? null, turn: first.turn ?? null, reason: first.reason ?? null }
}

/** hc's WaitResult, with the fields hc may leave out as null. */
export function waitOf(wait: WaitResult): HcWaitResult {
  return {
    terminal: wait.terminal,
    ended: wait.ended,
    reason: wait.reason,
    status: wait.status ?? null,
    exit_code: wait.exit_code ?? null,
    signal: wait.signal ?? null,
    turn: wait.turn,
  }
}

/** hc's SendResult, with its `wait` converted when the send waited. */
export function sendOf(sent: SendResult): HcSendResult {
  // `started` is null (not false) for a program that never reported a status (measured on 0.1.22, F3)
  return { turn: sent.turn, started: sent.started ?? null, status: sent.status ?? null, ...(sent.wait ? { wait: waitOf(sent.wait) } : {}) }
}

/** One `templates.list` entry; `error` is null for a template that loaded. */
export function templateOf(template: TemplateInfo): HcTemplate {
  return { name: template.name, description: template.description, command: template.command, error: template.error ?? null }
}

/** hc's hello answer, with the protocol generation this client speaks. */
export function helloOf(hello: HelloInfo): HcHello {
  return {
    core: { id: hello.core.id, name: hello.core.name },
    version: hello.version,
    generation: HC_GENERATION,
    keeps_running_after_logout: hello.keeps_running_after_logout ?? null,
    methods: [...hello.methods],
    features: [...hello.features],
  }
}

/**
 * One `event` notification's params as the port's HcEvent. A record inside it (`created`, `restarted`, a `labels`
 * event's `record`) becomes an HcTerminal; the other data is hc's own, as port.ts types it.
 */
export function eventOf(params: { seq: number; type: string; terminal?: string; machine?: string; data?: unknown }): HcEvent {
  const raw = isRecord(params.data) ? params.data : {}
  let data: unknown = raw
  if (params.type === 'created' || params.type === 'restarted') data = terminalOf(raw as unknown as Terminal)
  else if (params.type === 'labels' && isRecord(raw['record'])) data = { ...raw, record: terminalOf(raw['record'] as unknown as Terminal) }
  return {
    type: params.type,
    seq: params.seq,
    ...(params.terminal !== undefined ? { terminal: params.terminal } : {}),
    ...(params.machine !== undefined ? { machine: params.machine } : {}),
    data,
  } as HcEvent
}
