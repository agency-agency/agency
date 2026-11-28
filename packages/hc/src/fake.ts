// FakeHc: an in-memory HcPort for specs. It keeps hc's rules where the floor depends on them (measured against a
// private 0.1.22 core): addresses are never reused on one core, names only among live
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
  HcStatusWord,
  HcStreamItem,
  HcSubscribeFilter,
  HcSubscription,
  HcTemplate,
  HcTerminal,
  HcWaitResult,
} from './port.ts'
import { FakeTerminal, type FakeProgram } from './fake-program.ts'
import { FakeStreams } from './fake-streams.ts'
import {
  clone,
  failureError,
  HC_0_1_22_FEATURES,
  HC_0_1_22_METHODS,
  type FakeCall,
  type FakeFailure,
  type FakeHcOptions,
  type FakeMethod,
  type FakeStatusOptions,
  type FakeTemplate,
  labelsMatch,
  type Rec,
  statusRecord,
} from './fake-types.ts'
import { FakeWaiters, waitResult, waitResultNow } from './fake-waiters.ts'

// `@factory-floor/hc/fake` is the one entry point: specs import every piece of the fake from here
export { FakeTerminal, reportingAgent, type FakeProgram } from './fake-program.ts'
export {
  HC_0_1_22_FEATURES,
  HC_0_1_22_METHODS,
  type FakeCall,
  type FakeFailure,
  type FakeHcOptions,
  type FakeMethod,
  type FakeStatusOptions,
  type FakeTemplate,
} from './fake-types.ts'

const NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/
const ID_SHAPED = /^t[1-9][0-9bcdfghjkmnpqrstvwxyz]*$/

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
  private readonly streams = new FakeStreams(() => [...this.recs.values()].map((rec) => rec.t))
  private readonly waiters = new FakeWaiters()
  private readonly failures: Array<FakeFailure & { method: FakeMethod; left: number }> = []
  private readonly programs: Array<{ match: (request: HcRunRequest) => boolean; program: FakeProgram }> = []
  private nextNumber = 1
  private coreGeneration = 1
  private up = true
  private downWhy = ''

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
      return waitResultNow(rec.t) ?? this.waiters.wait(rec.t, timeoutS)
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
        result.wait = waitResultNow(rec.t) ?? (await this.waiters.wait(rec.t, options.timeout ?? 60))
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
      return this.streams.add(filter, on)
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
      this.waiters.settle(rec.t.address, waitResult(rec.t, true, 'status'))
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
    this.streams.heartbeat()
  }

  /** Subscribers stop receiving: they fall behind, as a reader that does not read does. */
  stallEvents(): void {
    this.streams.stall()
  }

  /** Stalled subscribers that missed events get one `missed` snapshot instead of the backlog. */
  releaseEvents(): void {
    this.streams.release()
  }

  /** The connection to the core drops: streams close, waits fail, and calls fail `no_core` until `reconnect`. */
  disconnect(why = 'connection to the core lost'): void {
    this.streams.closeAll(why)
    this.waiters.failAll(new HcUnavailable(why))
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
    this.streams.closeAll(wipe ? 'the core restarted with its state wiped' : 'the core restarted')
    this.waiters.failAll(new HcUnavailable('the core restarted'))
    this.streams.restart()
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
    this.streams.closeAll('the core stopped')
    this.up = false
    this.downWhy = 'the core stopped'
  }

  /** Resolves once every stream item queued so far has been delivered. */
  flush(): Promise<void> {
    return this.streams.flush()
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
    this.waiters.settle(rec.t.address, waitResult(rec.t, true, 'exit'))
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

  private emit<K extends HcEventType>(rec: Rec, type: K, data: HcEventData[K], before?: HcTerminal): void {
    this.streams.emit(rec.t, type, data, before)
  }
}
