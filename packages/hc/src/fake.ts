// FakeHc: an in-memory HcPort for specs. It keeps hc's rules where the floor depends on them (measured against a
// private 0.1.22 core in spikes/hc-sandbox.md): addresses are never reused on one core, names only among live
// terminals; `blocked` is checked before `if`, and `if` holds even under `force`; `turn` rises each time the root
// status leaves `working`; exit clears status (status event, then turn, then finished); `seq` rises by one per event
// and restarts with each core process. Specs drive the programs inside through `FakeTerminal` and the fake's
// scripting methods (core restarts, a dropped connection, a stalled subscriber that gets `missed`, injected errors).

import {
  HcBlocked,
  HcFinished,
  HcLive,
  HcNameTaken,
  HcNoCore,
  HcNotFound,
  HcPortError,
  HcStatusMismatch,
  HcUnavailable,
  HC_PORT_METHODS,
  hcError,
} from './port.ts'
import type {
  HcEndReason,
  HcEventData,
  HcEventType,
  HcFirstMessage,
  HcHello,
  HcPort,
  HcRunRequest,
  HcSendOptions,
  HcSendResult,
  HcStatus,
  HcStatusWord,
  HcStreamItem,
  HcSubscribeFilter,
  HcSubscription,
  HcTemplate,
  HcTerminal,
  HcWaitResult,
} from './port.ts'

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

/** The program inside a fake terminal. Both hooks run synchronously inside the call that triggers them. */
export interface FakeProgram {
  /** After `run` created the terminal (and its `created` event). */
  start?(terminal: FakeTerminal, request: HcRunRequest): void
  /** Text typed by `send`, or a template's first message. */
  input?(terminal: FakeTerminal, text: string): void
}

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

interface Rec {
  t: HcTerminal
  screen: string[]
  program: FakeProgram | undefined
}

interface Sub {
  filter: HcSubscribeFilter
  on: (item: HcStreamItem) => void
  /** Takes new items (false once its `closed` item is queued). */
  open: boolean
  /** The consumer called `close()`: nothing more reaches it. */
  unsubscribed: boolean
  behind: boolean
}

interface Waiter {
  address: string
  settle(result: HcWaitResult): void
  fail(error: Error): void
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/
const ID_SHAPED = /^t[1-9][0-9bcdfghjkmnpqrstvwxyz]*$/

function clone<T>(value: T): T {
  return structuredClone(value)
}

/** A handle on one fake terminal, for a spec to play the program inside it. */
export class FakeTerminal {
  readonly fake: FakeHc
  readonly address: string

  constructor(fake: FakeHc, address: string) {
    this.fake = fake
    this.address = address
  }

  /** A copy of the terminal record as hc would return it now. */
  get record(): HcTerminal {
    return this.fake.peek(this.address)
  }

  /** Write an OSC 7501 report. `clear` removes the addressed record (and its children), or every record. */
  status(state: HcStatusWord | 'clear', options: FakeStatusOptions = {}): this {
    this.fake.reportStatus(this.address, state, options)
    return this
  }

  /** Program output, readable with `read`. */
  print(text: string): this {
    this.fake.print(this.address, text)
    return this
  }

  /** The program exits by itself. */
  exit(code = 0): this {
    this.fake.end(this.address, 'exited', { exit_code: code, signal: null })
    return this
  }

  /** The program ends for any reason (`killed`, `holder_lost`, `server_stop`, ...). */
  end(reason: HcEndReason, facts: { exit_code?: number | null; signal?: number | null } = {}): this {
    this.fake.end(this.address, reason, facts)
    return this
  }

  /** A kept terminal lost its program: a `lost` event, and the terminal stays live. */
  lose(reason: HcEndReason = 'holder_lost'): this {
    this.fake.lose(this.address, reason)
    return this
  }
}

export class FakeHc implements HcPort {
  /** Every port call in order, with its arguments (a subscribe's listener left out). */
  readonly calls: FakeCall[] = []
  coreId: string
  readonly coreName: string
  version: string

  private readonly now: () => number
  private readonly size: { cols: number; rows: number }
  private readonly cwdExists: (cwd: string) => boolean
  private readonly templateList: FakeTemplate[]
  private readonly recs = new Map<string, Rec>()
  private readonly subs = new Set<Sub>()
  private readonly waiters = new Set<Waiter>()
  private readonly failures: Array<FakeFailure & { method: FakeMethod; left: number }> = []
  private readonly programs: Array<{ match: (request: HcRunRequest) => boolean; program: FakeProgram }> = []
  private readonly queue: Array<() => void> = []
  private nextNumber = 1
  private seqNo = 0
  private coreGeneration = 1
  private up = true
  private downWhy = ''
  private stalled = false
  private draining = false

  constructor(options: FakeHcOptions = {}) {
    this.coreId = options.coreId ?? 'fake-core-1'
    this.coreName = options.coreName ?? 'fake'
    this.version = options.version ?? '0.1.22'
    this.now = options.now ?? Date.now
    this.size = options.size ?? { cols: 120, rows: 40 }
    this.cwdExists = options.cwdExists ?? (() => true)
    this.templateList = (options.templates ?? []).map((template) => clone(template))
  }

  // ---- HcPort -------------------------------------------------------------------------------------------------

  hello(): Promise<HcHello> {
    return this.call('hello', [], () => ({
      core: { id: this.coreId, name: this.coreName },
      version: this.version,
      generation: 1,
      keeps_running_after_logout: null,
      methods: [...HC_0_1_22_METHODS],
      features: [...HC_0_1_22_FEATURES],
    }))
  }

  run(request: HcRunRequest): Promise<HcTerminal> {
    return this.call('run', [request], () => this.doRun(request))
  }

  get(terminal: string): Promise<HcTerminal | undefined> {
    return this.call('get', [terminal], () => {
      const rec = this.resolve(terminal)
      return rec ? clone(rec.t) : undefined
    })
  }

  list(query: { labels?: Record<string, string>; all?: boolean }): Promise<HcTerminal[]> {
    return this.call('list', [query], () =>
      [...this.recs.values()]
        .filter((rec) => (query.all || rec.t.state === 'live') && labelsMatch(rec.t.labels, query.labels))
        .map((rec) => clone(rec.t)),
    )
  }

  wait(terminal: string, timeoutS: number): Promise<HcWaitResult> {
    return this.call('wait', [terminal, timeoutS], () => {
      const rec = this.must(terminal)
      return this.waitResultNow(rec) ?? this.waitFor(rec, timeoutS)
    })
  }

  send(terminal: string, text: string, options: HcSendOptions = {}): Promise<HcSendResult> {
    return this.call('send', [terminal, text, options], async () => {
      const rec = this.must(terminal)
      const t = rec.t
      if (t.state === 'finished') throw new HcFinished(`${t.address} has finished (${t.reason ?? 'ended'})`, { method: 'terminal.send' })
      const word = t.status?.state ?? null
      if (word === 'blocked' && !options.force) {
        throw new HcBlocked(`${t.address} is blocked (${t.status?.kind ?? 'dialog'})`, {
          method: 'terminal.send',
          hint: `typing would answer its dialog; read its screen first (hc read ${t.address}), or --force`,
        })
      }
      if (options.if !== undefined && word !== options.if) {
        throw new HcStatusMismatch(`${t.address} is ${word ?? 'silent'}, not ${options.if}`, {
          method: 'terminal.send',
          hint: 'nothing was typed',
        })
      }
      const turn = t.turn
      this.typeInto(rec, text)
      const started = t.reported ? t.status?.state === 'working' || t.turn > turn : null
      const result: HcSendResult = { turn, started, status: word }
      if (options.wait) {
        result.wait = this.waitResultNow(rec) ?? (await this.waitFor(rec, options.timeout ?? 60))
      }
      return result
    })
  }

  kill(terminal: string): Promise<HcTerminal> {
    return this.call('kill', [terminal], () => {
      const rec = this.must(terminal)
      if (rec.t.state === 'live') this.finish(rec, 'killed', { exit_code: null, signal: 1 })
      return clone(rec.t)
    })
  }

  rm(terminal: string): Promise<void> {
    return this.call('rm', [terminal], () => {
      const rec = this.must(terminal)
      if (rec.t.state === 'live') {
        throw new HcLive(`${rec.t.address} is live`, { method: 'terminal.rm', hint: `kill it first: hc kill ${rec.t.address}` })
      }
      this.emit(rec, 'removed', {})
      this.recs.delete(rec.t.address)
    })
  }

  read(terminal: string, lines?: number): Promise<string> {
    return this.call('read', [terminal, lines], () => {
      const rec = this.must(terminal)
      const shown = lines !== undefined && lines > 0 ? rec.screen.slice(-lines) : rec.screen
      return shown.join('\n')
    })
  }

  label(terminal: string, labels: Record<string, string>): Promise<void> {
    return this.call('label', [terminal, labels], () => {
      const rec = this.must(terminal)
      for (const key of Object.keys(labels)) {
        if (key === '' || key.includes('=')) {
          throw hcError('invalid_params', `label key ${JSON.stringify(key)} must be non-empty and hold no "="`, {
            method: 'terminal.label',
          })
        }
      }
      const before = clone(rec.t)
      for (const [key, value] of Object.entries(labels)) {
        if (value === '') delete rec.t.labels[key]
        else rec.t.labels[key] = value
      }
      this.emit(rec, 'labels', { labels: { ...rec.t.labels } }, before)
    })
  }

  subscribe(filter: HcSubscribeFilter, on: (item: HcStreamItem) => void): Promise<HcSubscription> {
    return this.call('subscribe', [filter], () => {
      if (filter.terminal !== undefined) this.must(filter.terminal)
      const sub: Sub = { filter: clone(filter), on, open: true, unsubscribed: false, behind: false }
      this.subs.add(sub)
      return {
        seq: this.seqNo,
        terminals: this.snapshot(sub),
        close: () => {
          sub.unsubscribed = true
          sub.open = false
          this.subs.delete(sub)
        },
      }
    })
  }

  templates(): Promise<HcTemplate[]> {
    return this.call('templates', [], () =>
      this.templateList.map(({ name, description, command, error }) => ({ name, description, command, error: error ?? null })),
    )
  }

  // ---- scripting ----------------------------------------------------------------------------------------------

  /** Run `program` in every terminal whose request matches: a predicate, or a string naming `argv[0]` or the name. */
  program(match: string | ((request: HcRunRequest) => boolean), program: FakeProgram): this {
    const test = typeof match === 'string' ? (r: HcRunRequest) => r.argv[0] === match || r.name === match : match
    this.programs.push({ match: test, program })
    return this
  }

  /** Make the next matching call(s) of `method` fail with an hc error kind. */
  failNext(method: FakeMethod, failure: FakeFailure | string): this {
    const f = typeof failure === 'string' ? { kind: failure } : failure
    this.failures.push({ ...f, method, left: f.times ?? 1 })
    return this
  }

  /** A handle on a terminal (address or name), for playing its program. */
  terminal(terminal: string): FakeTerminal {
    return new FakeTerminal(this, this.must(terminal).t.address)
  }

  /** A copy of a terminal's record without recording a call. */
  peek(terminal: string): HcTerminal {
    return clone(this.must(terminal).t)
  }

  /** The `send` calls so far, for never-retry assertions. */
  sends(terminal?: string): FakeCall[] {
    return this.calls.filter((c) => c.method === 'send' && (terminal === undefined || c.args[0] === terminal))
  }

  reportStatus(terminal: string, state: HcStatusWord | 'clear', options: FakeStatusOptions = {}): void {
    const rec = this.must(terminal)
    if (rec.t.state !== 'live') throw new Error(`fake hc: ${rec.t.address} has finished; it cannot report`)
    const t = rec.t
    const wasWorking = t.status?.state === 'working'
    const wasWord = t.status?.state ?? null
    t.reported = true
    t.records ??= {}
    if (state === 'clear') {
      if (options.id === undefined) {
        t.status = null
        t.records = {}
      } else {
        for (const id of Object.keys(t.records)) {
          if (id === options.id || id.startsWith(`${options.id}/`)) delete t.records[id]
        }
      }
    } else {
      const record = statusRecord(state, options)
      if (options.id === undefined) t.status = record
      else t.records[options.id] = record
    }
    if ((t.status?.state ?? null) !== wasWord) t.status_ms = this.now()
    this.emit(rec, 'status', { status: clone(t.status), records: clone(t.records), reported: true })
    if (wasWorking && t.status?.state !== 'working') {
      t.turn += 1
      this.emit(rec, 'turn', { turn: t.turn, state: t.status?.state ?? null })
    }
    if (options.id === undefined && t.status !== null && t.status.state !== 'working') {
      this.settleWaiters(rec, this.waitResult(rec, true, 'status'))
    }
  }

  print(terminal: string, text: string): void {
    this.must(terminal).screen.push(...text.split('\n'))
  }

  /** The program ended (any reason). Status clears first, as on a real core. */
  end(terminal: string, reason: HcEndReason, facts: { exit_code?: number | null; signal?: number | null } = {}): void {
    const rec = this.must(terminal)
    if (reason === 'spawn_pending') {
      rec.t.reason = 'spawn_pending'
      return
    }
    this.finish(rec, reason, { exit_code: facts.exit_code ?? null, signal: facts.signal ?? null })
  }

  /** A kept terminal lost its program; it stays live. */
  lose(terminal: string, reason: HcEndReason = 'holder_lost'): void {
    const rec = this.must(terminal)
    rec.t.reason = reason
    rec.t.pid = null
    rec.t.foreground = null
    this.emit(rec, 'lost', { reason, exit_code: null, signal: null, finished_ms: null })
  }

  /** An idle stream's heartbeat. */
  heartbeat(): void {
    for (const sub of this.subs) this.deliver(sub, { type: 'heartbeat', seq: this.seqNo })
  }

  /** Subscribers stop receiving: they fall behind, as a reader that does not read does. */
  stallEvents(): void {
    this.stalled = true
  }

  /** Stalled subscribers that missed events get one `missed` snapshot instead of the backlog. */
  releaseEvents(): void {
    this.stalled = false
    for (const sub of this.subs) {
      if (!sub.behind) continue
      sub.behind = false
      this.deliver(sub, { type: 'missed', seq: this.seqNo, terminals: this.snapshot(sub) })
    }
  }

  /** The connection to the core drops: streams close, waits fail, and calls fail `no_core` until `reconnect`. */
  disconnect(why = 'connection to the core lost'): void {
    this.closeStreams(why)
    this.failWaiters(new HcUnavailable(why))
    this.up = false
    this.downWhy = why
  }

  reconnect(): void {
    this.up = true
    this.downWhy = ''
  }

  /**
   * A new core process. `wipe` (default): its state was wiped, so it has a new core id, no terminals, and addresses
   * start again at t1 (a stored address means nothing now). Without wipe (a planned restart) programs keep running
   * under the same id. Either way streams close and `seq` restarts.
   */
  restartCore(options: { wipe?: boolean; coreId?: string } = {}): void {
    const wipe = options.wipe ?? true
    this.closeStreams(wipe ? 'the core restarted with its state wiped' : 'the core restarted')
    this.failWaiters(new HcUnavailable('the core restarted'))
    this.seqNo = 0
    if (wipe) {
      this.recs.clear()
      this.nextNumber = 1
      this.coreGeneration += 1
      this.coreId = options.coreId ?? `fake-core-${this.coreGeneration}`
    } else if (options.coreId !== undefined) {
      this.coreId = options.coreId
    }
    this.up = true
  }

  /** `server.stop`: every live program ends with `server_stop`, then streams close and nothing listens any more. */
  stopCore(): void {
    for (const rec of this.recs.values()) {
      if (rec.t.state === 'live') this.finish(rec, 'server_stop', { exit_code: null, signal: 1 })
    }
    this.closeStreams('the core stopped')
    this.up = false
    this.downWhy = 'the core stopped'
  }

  /** Resolves once every stream item queued so far has been delivered. */
  flush(): Promise<void> {
    return new Promise((resolve) => {
      this.queue.push(resolve)
      this.schedule()
    })
  }

  // ---- internals ----------------------------------------------------------------------------------------------

  private async call<T>(method: FakeMethod, args: unknown[], body: () => T | Promise<T>): Promise<T> {
    this.calls.push({ method, args: clone(args) })
    if (!this.up) throw new HcNoCore(`no core: ${this.downWhy}`, { method: HC_PORT_METHODS[method] })
    const failure = this.takeFailure(method, args)
    if (failure && !(failure.kind === 'uncertain' && failure.applied !== false)) throw failureError(method, failure)
    const result = await body()
    if (failure) throw failureError(method, failure)
    return result
  }

  private takeFailure(method: FakeMethod, args: unknown[]): FakeFailure | undefined {
    const index = this.failures.findIndex((f) => f.method === method && f.left > 0 && (!f.when || f.when(args)))
    if (index < 0) return undefined
    const failure = this.failures[index]!
    failure.left -= 1
    if (failure.left <= 0) this.failures.splice(index, 1)
    return failure
  }

  private doRun(request: HcRunRequest): HcTerminal {
    const method = 'terminal.run'
    if (!Array.isArray(request.argv) || request.argv.length === 0) {
      throw hcError('invalid_params', 'argv must name a program', { method })
    }
    if (!NAME.test(request.name) || ID_SHAPED.test(request.name)) {
      throw hcError(
        'invalid_params',
        `invalid name ${JSON.stringify(request.name)}: 1-32 of a-z 0-9 - _ ., starting alphanumeric, not shaped like an id`,
        { method },
      )
    }
    const holder = [...this.recs.values()].find((rec) => rec.t.state === 'live' && rec.t.name === request.name)
    if (holder) {
      throw new HcNameTaken(`name ${JSON.stringify(request.name)} is taken by ${holder.t.address}`, {
        method,
        hint: 'pick another name, or remove that terminal',
      })
    }
    const argv0 = request.argv[0]!
    const template = this.templateList.find((t) => t.name === argv0)
    if (!this.cwdExists(request.cwd)) {
      throw hcError('spawn_failed', `cannot start ${JSON.stringify(argv0)}: No such file or directory`, { method })
    }
    const number = this.nextNumber++
    const address = `t${number}`
    const pid = 1000 + number
    const t: HcTerminal = {
      address,
      name: request.name,
      argv: [...request.argv],
      cwd: request.cwd,
      state: 'live',
      pid,
      exit_code: null,
      signal: null,
      reason: null,
      created_ms: this.now(),
      finished_ms: null,
      cols: this.size.cols,
      rows: this.size.rows,
      labels: { ...request.labels },
      parent: null,
      keep: false,
      rm: false,
      template: template ? template.name : null,
      status: null,
      records: {},
      status_ms: null,
      turn: 0,
      reported: false,
      title: null,
      foreground: { pid, name: argv0.split('/').pop() ?? argv0, argv: [...request.argv], cwd: request.cwd },
      screen: 'exact',
    }
    const program = this.programs.find((p) => p.match(request))?.program
    const rec: Rec = { t, screen: [], program }
    this.recs.set(address, rec)
    this.emit(rec, 'created', clone(t))
    program?.start?.(new FakeTerminal(this, address), request)
    if (template) {
      const firstMessage: HcFirstMessage = {
        sent: true,
        started: null,
        turn: null,
        reason: null,
        ...template.firstMessage,
      }
      if (firstMessage.sent && t.state === 'live') {
        const turn = t.turn
        this.typeInto(rec, request.argv.slice(1).join(' '))
        firstMessage.turn ??= turn
        firstMessage.started ??= t.reported ? t.status?.state === 'working' || t.turn > turn : null
      }
      t.first_message = firstMessage
    }
    return clone(t)
  }

  private typeInto(rec: Rec, text: string): void {
    rec.screen.push(...text.split('\n'))
    rec.program?.input?.(new FakeTerminal(this, rec.t.address), text)
  }

  private finish(rec: Rec, reason: HcEndReason, facts: { exit_code: number | null; signal: number | null }): void {
    const t = rec.t
    if (t.state === 'finished') return
    const wasWorking = t.status?.state === 'working'
    const wasWord = t.status?.state ?? null
    const had = t.status !== null || Object.keys(t.records ?? {}).length > 0
    t.status = null
    t.records = {}
    if (wasWord !== null) t.status_ms = this.now()
    if (had) this.emit(rec, 'status', { status: null, records: {}, reported: t.reported })
    if (wasWorking) {
      t.turn += 1
      this.emit(rec, 'turn', { turn: t.turn, state: null })
    }
    t.state = 'finished'
    t.reason = reason
    t.exit_code = facts.exit_code
    t.signal = facts.signal
    t.finished_ms = this.now()
    t.pid = null
    t.foreground = null
    this.emit(rec, 'finished', { reason, exit_code: t.exit_code, signal: t.signal, finished_ms: t.finished_ms })
    this.settleWaiters(rec, this.waitResult(rec, true, 'exit'))
  }

  private resolve(terminal: string): Rec | undefined {
    const byAddress = this.recs.get(terminal)
    if (byAddress) return byAddress
    let newestFinished: Rec | undefined
    for (const rec of this.recs.values()) {
      if (rec.t.name !== terminal) continue
      if (rec.t.state === 'live') return rec
      newestFinished = rec
    }
    return newestFinished
  }

  private must(terminal: string): Rec {
    const rec = this.resolve(terminal)
    if (!rec) throw new HcNotFound(`no terminal ${terminal}`)
    return rec
  }

  private waitResult(rec: Rec, ended: boolean, reason: HcWaitResult['reason']): HcWaitResult {
    const t = rec.t
    return {
      terminal: t.address,
      ended,
      reason,
      status: t.status?.state ?? null,
      exit_code: t.exit_code,
      signal: t.signal,
      turn: t.turn,
    }
  }

  /** A wait that can answer at once: the program has ended, or it reports and is not working. */
  private waitResultNow(rec: Rec): HcWaitResult | undefined {
    if (rec.t.state === 'finished') return this.waitResult(rec, true, 'exit')
    if (rec.t.reported && rec.t.status !== null && rec.t.status.state !== 'working') {
      return this.waitResult(rec, true, 'status')
    }
    return undefined
  }

  /** Settles when the program stops working or ends; `ended: false` after `timeoutS`. */
  private waitFor(rec: Rec, timeoutS: number): Promise<HcWaitResult> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        resolve(this.waitResult(rec, false, 'timeout'))
      }, timeoutS * 1000)
      const waiter: Waiter = {
        address: rec.t.address,
        settle: (result) => {
          clearTimeout(timer)
          resolve(result)
        },
        fail: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      }
      this.waiters.add(waiter)
    })
  }

  private settleWaiters(rec: Rec, result: HcWaitResult): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.address !== rec.t.address) continue
      this.waiters.delete(waiter)
      waiter.settle(clone(result))
    }
  }

  private failWaiters(error: Error): void {
    for (const waiter of [...this.waiters]) {
      this.waiters.delete(waiter)
      waiter.fail(error)
    }
  }

  private matches(sub: Sub, t: HcTerminal): boolean {
    const f = sub.filter
    if (f.terminal !== undefined && f.terminal !== t.address && f.terminal !== t.name) return false
    return labelsMatch(t.labels, f.labels)
  }

  private snapshot(sub: Sub): HcTerminal[] {
    return [...this.recs.values()].filter((rec) => this.matches(sub, rec.t)).map((rec) => clone(rec.t))
  }

  private emit<K extends HcEventType>(rec: Rec, type: K, data: HcEventData[K], before?: HcTerminal): void {
    this.seqNo += 1
    const seq = this.seqNo
    for (const sub of this.subs) {
      const now = this.matches(sub, rec.t)
      const was = before ? this.matches(sub, before) : now
      if (!now && !was) continue
      let payload: unknown = data
      if (type === 'labels' && now && !was) payload = { ...(data as HcEventData['labels']), record: clone(rec.t) }
      this.deliver(sub, { type, seq, terminal: rec.t.address, data: clone(payload) } as HcStreamItem)
    }
  }

  private deliver(sub: Sub, item: HcStreamItem): void {
    if (!sub.open) return
    if (this.stalled && item.type !== 'closed') {
      sub.behind = true
      return
    }
    if (item.type === 'closed') {
      sub.open = false
      this.subs.delete(sub)
    }
    this.queue.push(() => {
      if (!sub.unsubscribed) sub.on(item)
    })
    this.schedule()
  }

  private closeStreams(why: string): void {
    for (const sub of [...this.subs]) this.deliver(sub, { type: 'closed', why })
  }

  private schedule(): void {
    if (this.draining) return
    this.draining = true
    queueMicrotask(() => {
      while (this.queue.length > 0) {
        const next = this.queue.shift()!
        try {
          next()
        } catch (error) {
          // A listener's failure is the spec's failure: surface it as an uncaught error, keep delivering.
          queueMicrotask(() => {
            throw error
          })
        }
      }
      this.draining = false
    })
  }
}

function labelsMatch(labels: Record<string, string>, filter: Record<string, string> | undefined): boolean {
  if (!filter) return true
  return Object.entries(filter).every(([key, value]) => labels[key] === value)
}

function statusRecord(state: HcStatusWord, options: FakeStatusOptions): HcStatus {
  const record: HcStatus = { state }
  if (state === 'blocked' && options.kind !== undefined) record.kind = options.kind
  if (options.msg !== undefined) record.msg = options.msg
  if ((state === 'working' || state === 'blocked') && options.progress !== undefined) record.progress = options.progress
  if (options.app !== undefined) record.app = options.app
  if (options.title !== undefined) record.title = options.title
  return record
}

function failureError(method: FakeMethod, failure: FakeFailure): HcPortError {
  const hcMethod = HC_PORT_METHODS[method]
  const message = failure.message ?? (failure.kind === 'uncertain' ? `no answer to ${hcMethod}` : `${hcMethod} failed: ${failure.kind}`)
  return hcError(failure.kind, message, {
    method: hcMethod,
    ...(failure.hint === undefined ? {} : { hint: failure.hint }),
  })
}

/** A program that reports like a well-behaved agent: idle at start; each input is a turn (working, then `reply`). */
export function reportingAgent(options: { app?: string; reply?: (terminal: FakeTerminal, text: string) => void } = {}): FakeProgram {
  const app = options.app ?? 'fake-agent'
  return {
    start(terminal) {
      terminal.status('idle', { app })
    },
    input(terminal, text) {
      terminal.status('working', { app })
      if (options.reply) options.reply(terminal, text)
      else terminal.status('done', { app })
    },
  }
}
