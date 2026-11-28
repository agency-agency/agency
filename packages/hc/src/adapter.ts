// The HcPort over `@factory-floor/hc-client` (plan P2 F11): each port method is one hc call on an HcConnection, with
// that client's per-method timeouts. hc's records (the generated `hc-api.generated.ts` types) become the port's
// records here, so a schema field that no longer fits the port fails the typecheck in this file. Errors become the
// port's typed errors by hc's `data.kind`; a call whose answer never came (a timeout, the line ending after the write)
// is `HcUncertain` and is never retried here: a send or a run may have happened, and only evidence says whether.

import {
  EVENT_LINE_BYTES,
  type FirstMessage,
  type HcConnection,
  HcError,
  type HcMethod,
  type HcMethods,
  type HelloInfo,
  HC_GENERATION,
  isRecord,
  makeLineReader,
  type SendResult,
  type Status,
  type TemplateInfo,
  type Terminal,
  type WaitResult,
} from '@factory-floor/hc-client'
import {
  type HcEvent,
  type HcFirstMessage,
  type HcHello,
  type HcPort,
  HcPortError,
  type HcSendResult,
  type HcStatus,
  type HcStreamItem,
  type HcSubscribeFilter,
  type HcSubscription,
  type HcTemplate,
  type HcTerminal,
  type HcWaitResult,
  HcNoCore,
  HcUncertain,
  HcUnavailable,
  hcError,
} from './port.ts'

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

// ---- records ------------------------------------------------------------------------------------------------------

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

export function firstMessageOf(first: FirstMessage): HcFirstMessage {
  return { sent: first.sent, started: first.started ?? null, turn: first.turn ?? null, reason: first.reason ?? null }
}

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

export function sendOf(sent: SendResult): HcSendResult {
  // `started` is null (not false) for a program that never reported a status (measured on 0.1.22, F3)
  return { turn: sent.turn, started: sent.started ?? null, status: sent.status ?? null, ...(sent.wait ? { wait: waitOf(sent.wait) } : {}) }
}

export function templateOf(template: TemplateInfo): HcTemplate {
  return { name: template.name, description: template.description, command: template.command, error: template.error ?? null }
}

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

// ---- errors -------------------------------------------------------------------------------------------------------

/**
 * The port error for what a call through `method` threw. hc's refusals keep their `data.kind` (HcBlocked, HcNotFound,
 * …). A call that may have been carried out is HcUncertain. This side's own kinds: `no_core` is HcNoCore; a line that
 * ended or timed out before the request was written is HcUnavailable (nothing happened: try later). Anything that is
 * not an HcError is a bug and is thrown as it is.
 */
export function portError(error: unknown, method: string): unknown {
  if (error instanceof HcPortError) return error
  if (!(error instanceof HcError)) return error
  const options = { method, cause: error, ...(error.hint !== undefined ? { hint: error.hint } : {}) }
  if (error.uncertain) return new HcUncertain(`hc ${method}: ${error.message} (${error.kind}); it may have been carried out`, options)
  switch (error.kind) {
    case 'no_core':
      return new HcNoCore(error.message, options)
    case 'closed':
    case 'timeout':
    case 'bad_frame':
    case 'bad_hello':
      return new HcUnavailable(`hc ${method} was not sent: ${error.message} (${error.kind})`, options)
    default:
      return hcError(error.kind, error.message, options)
  }
}

// ---- the port -----------------------------------------------------------------------------------------------------

/** HcPort over an HcConnection. */
export function createHcPort(connection: HcCaller, options: HcPortOptions = {}): HcPort {
  const caller = options.caller !== undefined ? { caller: options.caller } : {}
  const listenerError = options.onListenerError ?? ((error: unknown) => queueMicrotask(() => { throw error }))

  async function call<M extends HcMethod>(method: M, params: HcMethods[M]['params']): Promise<HcMethods[M]['result']> {
    const refused = options.gate?.()
    if (refused) throw refused
    try {
      return await connection.call(method, params)
    } catch (error) {
      throw portError(error, method)
    }
  }

  async function subscribe(filter: HcSubscribeFilter, on: (item: HcStreamItem) => void): Promise<HcSubscription> {
    const refused = options.gate?.()
    if (refused) throw refused
    // Items are held until the subscriber has its snapshot: hc may send a stream's first lines with the reply.
    const held: HcStreamItem[] = []
    let ready = false
    let ended = false
    let unsubscribed = false
    let floor = -1
    let channel: { close(): Promise<void> } | null = null
    const deliver = (item: HcStreamItem) => {
      if (unsubscribed) return
      if (item.type === 'missed') floor = item.seq
      else if (item.type !== 'closed' && item.type !== 'heartbeat' && item.seq <= floor) return
      try {
        on(item)
      } catch (error) {
        listenerError(error)
      }
    }
    const push = (item: HcStreamItem) => {
      if (ended || unsubscribed) return
      if (item.type === 'closed') {
        ended = true
        void channel?.close().catch(() => {})
      }
      if (ready) deliver(item)
      else held.push(item)
    }
    const read = makeLineReader(EVENT_LINE_BYTES, (line) => {
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        push({ type: 'closed', why: 'hc sent an event line that is not JSON' })
        return
      }
      if (!isRecord(message) || !isRecord(message['params'])) return
      const params = message['params']
      const seq = typeof params['seq'] === 'number' ? params['seq'] : null
      if (seq === null) return
      if (message['method'] === 'heartbeat') push({ type: 'heartbeat', seq })
      else if (message['method'] === 'missed') {
        // an empty list here would tell the subscriber every terminal is gone: without its snapshot the stream is over
        if (!Array.isArray(params['terminals'])) push({ type: 'closed', why: 'hc sent a missed without its snapshot' })
        else push({ type: 'missed', seq, terminals: params['terminals'].filter(isRecord).map((t) => terminalOf(t as unknown as Terminal)) })
      } else if (message['method'] === 'event' && typeof params['type'] === 'string') {
        push(eventOf({
          seq,
          type: params['type'],
          ...(typeof params['terminal'] === 'string' ? { terminal: params['terminal'] } : {}),
          ...(typeof params['machine'] === 'string' ? { machine: params['machine'] } : {}),
          data: params['data'],
        }))
      }
    }, (bytes) => push({ type: 'closed', why: `an event line of ${bytes} bytes is over hc's ${EVENT_LINE_BYTES}-byte limit` }))
    let opened: Awaited<ReturnType<HcCaller['open']>>
    try {
      opened = await connection.open('events.subscribe', {
        ...(filter.labels !== undefined ? { labels: filter.labels } : {}),
        ...(filter.terminal !== undefined ? { terminal: filter.terminal } : {}),
      }, {
        onData: read,
        onClose: (reason) => push({ type: 'closed', why: typeof reason?.['reason'] === 'string' ? reason['reason'] : 'the event stream closed' }),
      })
    } catch (error) {
      throw portError(error, 'events.subscribe')
    }
    channel = opened.channel
    if (ended) void channel.close().catch(() => {})
    const { seq, terminals } = opened.result as { seq: number; terminals: Terminal[] }
    floor = seq
    // after the subscriber's own continuation has taken the snapshot: then what came early, in order
    setImmediate(() => {
      ready = true
      for (const item of held.splice(0)) deliver(item)
    })
    return {
      seq,
      terminals: terminals.map(terminalOf),
      close: () => {
        if (unsubscribed) return
        unsubscribed = true
        if (!ended) void channel?.close().catch(() => {})
      },
    }
  }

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
