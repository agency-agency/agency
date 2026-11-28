/**
 * HcPort: the one view of herdr-core (hc) the floor's domain code uses. The executor, the control handlers and the
 * tools take an HcPort; the `hc` service (service.ts) implements it over `@factory-floor/hc-client` (adapter.ts), and
 * FakeHc (fake.ts) implements it in memory for specs. Shapes follow the hc 0.1.22 OpenRPC schema (Terminal, Status,
 * FirstMessage, WaitResult, SendResult, SubscribeResult and the `event`/`missed`/`heartbeat` notifications); see
 * LINEAGE.md. records.ts converts the generated records of `hc-api.generated.ts` into these, so a schema change that
 * breaks a field here fails the typecheck there.
 * @module @factory-floor/hc/port
 */

import { HcError, type HcMethod, type HcMethods } from '@factory-floor/hc-client'

/** The status words a program reports through OSC 7501. Words are the program's own; hc translates nothing. */
export type HcStatusWord = 'idle' | 'working' | 'done' | 'blocked' | 'error'
export type HcBlockedKind = 'permission' | 'question' | 'auth'

/** One OSC 7501 record. */
export interface HcStatus {
  state: HcStatusWord | (string & {})
  kind?: HcBlockedKind | (string & {}) | null
  msg?: string
  progress?: number | null
  app?: string
  title?: string
}

/**
 * Why a program ended (finished terminals) or is pending (live ones). `signaled` and `spawn_pending` occur on live
 * kept terminals; the others on finished ones.
 */
export type HcEndReason =
  | 'exited'
  | 'killed'
  | 'server_stop'
  | 'host_shutdown'
  | 'signaled'
  | 'holder_lost'
  | 'stopped_by_restart'
  | 'spawn_pending'

export const HC_END_REASONS: readonly HcEndReason[] = [
  'exited',
  'killed',
  'server_stop',
  'host_shutdown',
  'signaled',
  'holder_lost',
  'stopped_by_restart',
  'spawn_pending',
]

/** A template launch's first message. `sent: false` means the task was not typed: read the screen, never resend. */
export interface HcFirstMessage {
  sent: boolean
  started: boolean | null
  turn: number | null
  reason: string | null
}

export interface HcForeground {
  pid: number
  name: string
  argv: string[]
  cwd: string
}

/** The hc `Terminal` record. `address` is `t7` (or `machine/t7`) and is never reused on one core; names are. */
export interface HcTerminal {
  address: string
  name?: string | null
  argv: string[]
  cwd: string
  state: 'live' | 'finished'
  pid?: number | null
  exit_code: number | null
  signal: number | null
  reason?: HcEndReason | (string & {}) | null
  created_ms: number
  finished_ms?: number | null
  cols: number
  rows: number
  labels: Record<string, string>
  parent?: string | null
  keep?: boolean
  rm?: boolean
  template?: string | null
  status: HcStatus | null
  records?: Record<string, HcStatus>
  status_ms: number | null
  turn: number
  reported: boolean
  title?: string | null
  foreground?: HcForeground | null
  screen: 'exact' | 'inexact' | (string & {})
  first_message?: HcFirstMessage | null
}

export interface HcHello {
  core: { id: string; name: string }
  version: string
  generation: number
  keeps_running_after_logout: boolean | null
  methods: string[]
  features: string[]
}

/** `terminal.run` as the floor calls it: always detached from any parent, never notifying one. */
export interface HcRunRequest {
  /** Recipe argv, or `[templateName, brief]`: hc then types the template body plus the brief once the program is ready. */
  argv: string[]
  cwd: string
  env: Record<string, string>
  labels: Record<string, string>
  /** 1-32 of `[a-z0-9-_.]`, starting alphanumeric, not id-shaped; unique among live terminals (else `name_taken`). */
  name: string
  outlive_parent: true
  no_parent: true
  no_notify: true
  keep?: false
  rm?: false
  /** A machine name or core id, for a terminal on another connected core. */
  on?: string
}

export interface HcWaitResult {
  terminal: string
  /** False on timeout: a check-in, the terminal still runs. */
  ended: boolean
  reason: 'status' | 'exit' | 'output' | 'timeout' | 'not_started' | 'children' | 'message' | (string & {})
  status: string | null
  exit_code: number | null
  signal: number | null
  turn: number
}

export interface HcSendResult {
  /** The turn when the text went in. */
  turn: number
  /** Whether it went `working` within a few seconds; null when the program does not report status. */
  started: boolean | null
  /** The status word when the text went in (null: it never said). */
  status: string | null
  wait?: HcWaitResult | null
}

export interface HcSendOptions {
  /** Refuse (`status_mismatch`) unless the program's status word is this one. Still enforced under `force`. */
  if?: 'idle' | 'working'
  /** Type even into a `blocked` program (it would answer its dialog). */
  force?: boolean
  wait?: boolean
  /** Seconds, with `wait`. */
  timeout?: number
}

export interface HcTemplate {
  name: string
  description: string
  command: string
  error?: string | null
}

export interface HcSubscribeFilter {
  labels?: Record<string, string>
  terminal?: string
}

/** The `data` of each hc `event` notification, by its `type`. */
export interface HcEventData {
  created: HcTerminal
  restarted: HcTerminal
  lost: { reason: HcEndReason | (string & {}) | null; exit_code: number | null; signal: number | null; finished_ms: null }
  finished: { reason: HcEndReason | (string & {}) | null; exit_code: number | null; signal: number | null; finished_ms: number | null }
  removed: Record<string, never>
  keep: { keep: boolean }
  status: { status: HcStatus | null; records: Record<string, HcStatus>; reported: boolean }
  /** `state` is the root word the turn ended on: null when the status cleared or the program exited. */
  turn: { turn: number; state: string | null }
  title: { title: string | null }
  /** `record` present: the terminal newly matches the subscriber's label filter. */
  labels: { labels: Record<string, string>; record?: HcTerminal }
  size: { cols: number; rows: number }
  foreground: HcForeground | null
  doc: { name: string; version: number }
}

export type HcEventType = keyof HcEventData

export const HC_EVENT_TYPES: readonly HcEventType[] = [
  'created',
  'restarted',
  'lost',
  'finished',
  'removed',
  'keep',
  'status',
  'turn',
  'title',
  'labels',
  'size',
  'foreground',
  'doc',
]

/** One hc `event` notification. `terminal` is absent on `doc` events; `machine` is set for a remote core's. */
export type HcEvent = {
  [K in HcEventType]: { type: K; seq: number; terminal?: string; machine?: string; data: HcEventData[K] }
}[HcEventType]

/** Sent every 15 s on an idle stream. */
export interface HcHeartbeat {
  type: 'heartbeat'
  seq: number
}

/** The subscriber fell behind: replace every terminal with these and drop events whose seq is not above `seq`. */
export interface HcMissed {
  type: 'missed'
  seq: number
  terminals: HcTerminal[]
}

/**
 * The stream ended (the connection dropped, or the core stopped or restarted). The subscription is over; `seq`
 * restarts with each core process, so the consumer subscribes again and starts from that fresh snapshot.
 */
export interface HcStreamClosed {
  type: 'closed'
  why: string
}

export type HcStreamItem = HcEvent | HcHeartbeat | HcMissed | HcStreamClosed

export interface HcSubscription {
  /** Events after this sequence number follow. */
  seq: number
  terminals: HcTerminal[]
  close(): void
}

export interface HcPort {
  /** @returns what the core said of itself: its version, id, methods and features. */
  hello(): Promise<HcHello>
  /**
   * Starts one program as a terminal. Errors: invalid_params name_taken spawn_failed unavailable invalid_template
   * not_found machine_unknown config.
   * @param req - the program, its directory, environment, labels and name.
   * @returns the new terminal's record.
   */
  run(req: HcRunRequest): Promise<HcTerminal>
  /**
   * @param terminal - an address or a name.
   * @returns the record, or undefined for `not_found`.
   */
  get(terminal: string): Promise<HcTerminal | undefined>
  /**
   * Live terminals, or finished ones too with `all`. Label filters AND together.
   * @param query - the label filter and `all`.
   * @returns the matching records.
   */
  list(query: { labels?: Record<string, string>; all?: boolean }): Promise<HcTerminal[]>
  /**
   * @param terminal - an address or a name.
   * @param timeoutS - the check-in, in seconds.
   * @returns how it ended; `ended: false` on timeout (a check-in).
   */
  wait(terminal: string, timeoutS: number): Promise<HcWaitResult>
  /**
   * Types text into the terminal. Errors: finished blocked status_mismatch not_found unavailable cancelled.
   * @param terminal - an address or a name.
   * @param text - what to type.
   * @param options - the status guard `if`, `force`, and `wait` with its `timeout` in seconds.
   * @returns what hc answered (SendResult).
   */
  send(terminal: string, text: string, options?: HcSendOptions): Promise<HcSendResult>
  /**
   * Hangup, then terminate, then kill. hc may answer before the program has ended.
   * @param terminal - an address or a name.
   * @returns the record as hc has it then.
   */
  kill(terminal: string): Promise<HcTerminal>
  /**
   * Finished terminals only: a live one raises `HcLive`.
   * @param terminal - an address or a name.
   */
  rm(terminal: string): Promise<void>
  /**
   * @param terminal - an address or a name.
   * @param lines - how many of the last lines; hc's default when absent.
   * @returns the screen text.
   */
  read(terminal: string, lines?: number): Promise<string>
  /**
   * @param terminal - an address or a name.
   * @param labels - the labels to set; `key: ""` removes that label.
   */
  label(terminal: string, labels: Record<string, string>): Promise<void>
  /**
   * hc's events on a stream of their own: the snapshot is returned, then the items follow, held until the caller has
   * taken it. A listener that throws never ends the stream.
   * @param filter - labels and a terminal.
   * @param on - every event, heartbeat, `missed`, and the one `closed` that ends the stream.
   * @returns hc's snapshot and `close()`.
   */
  subscribe(filter: HcSubscribeFilter, on: (item: HcStreamItem) => void): Promise<HcSubscription>
  /** @returns the program templates the core knows. */
  templates(): Promise<HcTemplate[]>
}

// ---------------------------------------------------------------------------------------------------------------
// Errors. hc errors carry a stable `data.kind`; the port raises one class per kind the floor acts on, and
// `HcPortError` for the rest. `uncertain` is true when the outcome is unknown (a timeout or a lost connection after
// the request was written): such a call is never retried, and its effect is learnt from evidence.

/**
 * Every kind an HcPortError carries: those in the hc 0.1.22 schema, this side's own (`no_core`, `aborted`,
 * `live_core_refused`; `incompatible` is both), `uncertain` (no answer came), `unknown_method` (the JSON-RPC level) and
 * `unknown`, for a kind a newer hc sent that this port does not name (the message then carries it).
 */
export const HC_ERROR_KINDS = [
  'aborted',
  'already_added',
  'blocked',
  'cancelled',
  'config',
  'conflict',
  'edit_failed',
  'finished',
  'hc_missing',
  'incompatible',
  'internal',
  'invalid_params',
  'invalid_template',
  'io',
  'live',
  'live_core_refused',
  'machine_unknown',
  'name_taken',
  'needs_framed',
  'needs_target',
  'needs_update',
  'no_core',
  'not_found',
  'not_text',
  'spawn_failed',
  'status_mismatch',
  'uncertain',
  'unavailable',
  'unknown',
  'unknown_method',
  'unreachable',
  'unsupported_generation',
] as const

export type HcErrorKind = (typeof HC_ERROR_KINDS)[number]

// a kind the schema adds to a method's errors, and the list above lacks, fails the typecheck here
type AllListed<Kinds extends HcErrorKind> = Kinds
export type HcSchemaErrorKind = AllListed<HcMethods[HcMethod]['errors']>

function isErrorKind(kind: string): kind is HcErrorKind {
  return (HC_ERROR_KINDS as readonly string[]).includes(kind)
}

export interface HcErrorOptions {
  hint?: string
  method?: string
  uncertain?: boolean
  cause?: unknown
}

export class HcPortError extends Error {
  readonly kind: HcErrorKind
  readonly hint: string | undefined
  readonly method: string | undefined
  readonly uncertain: boolean

  constructor(kind: HcErrorKind, message: string, options: HcErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = new.target.name
    this.kind = kind
    this.hint = options.hint
    this.method = options.method
    this.uncertain = options.uncertain ?? false
  }
}

/** A live terminal already has this name. The executor adopts it when its labels name the same Assignment. */
export class HcNameTaken extends HcPortError {
  constructor(message: string, options?: HcErrorOptions) {
    super('name_taken', message, options)
  }
}

/** The program shows a dialog (`kind` permission, question or auth); typing would answer it. Nothing was typed. */
export class HcBlocked extends HcPortError {
  constructor(message: string, options?: HcErrorOptions) {
    super('blocked', message, options)
  }
}

/** A send's `if` did not hold. Nothing was typed. */
export class HcStatusMismatch extends HcPortError {
  constructor(message: string, options?: HcErrorOptions) {
    super('status_mismatch', message, options)
  }
}

/** The terminal's program has ended. */
export class HcFinished extends HcPortError {
  constructor(message: string, options?: HcErrorOptions) {
    super('finished', message, options)
  }
}

/** The core is recovering the terminal, or cannot do this right now. */
export class HcUnavailable extends HcPortError {
  constructor(message: string, options?: HcErrorOptions) {
    super('unavailable', message, options)
  }
}

/** No core listens on the socket (ENOENT or ECONNREFUSED). The floor never starts one. */
export class HcNoCore extends HcPortError {
  constructor(message: string, options?: HcErrorOptions) {
    super('no_core', message, options)
  }
}

/** `rm` of a terminal whose program still runs: kill it first. */
export class HcLive extends HcPortError {
  constructor(message: string, options?: HcErrorOptions) {
    super('live', message, options)
  }
}

export class HcNotFound extends HcPortError {
  constructor(message: string, options?: HcErrorOptions) {
    super('not_found', message, options)
  }
}

/** The request may have been carried out: no answer came. Never retried. */
export class HcUncertain extends HcPortError {
  constructor(message: string, options?: Omit<HcErrorOptions, 'uncertain'>) {
    super('uncertain', message, { ...options, uncertain: true })
  }
}

const ERROR_CLASSES: Record<string, new (message: string, options?: HcErrorOptions) => HcPortError> = {
  name_taken: HcNameTaken,
  blocked: HcBlocked,
  status_mismatch: HcStatusMismatch,
  finished: HcFinished,
  unavailable: HcUnavailable,
  no_core: HcNoCore,
  live: HcLive,
  not_found: HcNotFound,
  uncertain: HcUncertain,
}

/**
 * The typed error for an hc `data.kind`: its class where the floor singles the kind out, else `HcPortError`.
 * @param kind - hc's `data.kind`, or one of this side's own.
 * @param message - what went wrong.
 * @param options - the hint, method, cause and whether the outcome is uncertain.
 * @returns the error; a kind this port does not know (a newer hc's) is `unknown`, with the word kept in the message.
 */
export function hcError(kind: string, message: string, options: HcErrorOptions = {}): HcPortError {
  const Class = ERROR_CLASSES[kind]
  if (Class) return new Class(message, options)
  if (!isErrorKind(kind)) return new HcPortError('unknown', `${message} (hc kind ${kind})`, options)
  return new HcPortError(kind, message, options)
}

/**
 * The port error for what a call through `method` threw. hc's refusals keep their `data.kind` (HcBlocked, HcNotFound,
 * …). A call that may have been carried out is HcUncertain. This side's own kinds: `no_core` is HcNoCore; a line that
 * ended or timed out before the request was written is HcUnavailable (nothing happened: try later).
 * @param error - what the hc-client call threw.
 * @param method - the hc method it called, for the message and `method`.
 * @returns the port error; an HcPortError as it is, and anything that is not an HcError (a bug) as it is.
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

/**
 * @param error - anything caught.
 * @param kind - the kind it must carry; any kind when absent.
 * @returns whether it is an HcPortError (of that kind).
 */
export function isHcError(error: unknown, kind?: HcErrorKind): error is HcPortError {
  return error instanceof HcPortError && (kind === undefined || error.kind === kind)
}

/** The hc method behind each HcPort method: the floor's required set for the `compat` check (methods ⊇ these). */
export const HC_PORT_METHODS = {
  hello: 'hello',
  run: 'terminal.run',
  get: 'terminal.get',
  list: 'terminal.list',
  wait: 'terminal.wait',
  send: 'terminal.send',
  kill: 'terminal.kill',
  rm: 'terminal.rm',
  read: 'terminal.read',
  label: 'terminal.label',
  subscribe: 'events.subscribe',
  templates: 'templates.list',
} as const satisfies Record<keyof HcPort, HcMethod>
