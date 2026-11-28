/**
 * The floor's one unfiltered view of hc's event stream (plan P2 F11, §3): it follows the stream across gaps with
 * `followEvents` (snapshot, then newer events; any doubt → lost, resubscribe with backoff, fresh snapshot), checks each
 * core it meets against the floor's compatibility gate, keeps the terminals as the stream has them, and tells the
 * service what happened as named changes (the service emits them as `hc/*` Cordis events). Consumers filter; nobody
 * opens a second unfiltered subscription. It never starts a core: with none, it waits and tries again.
 * @module @factory-floor/hc/feed
 */

import {
  assertCompatible,
  FLOOR_USES,
  type Follower,
  type FollowOptions,
  followEvents,
  type HcConnection,
  type HcEvent as WireEvent,
  type HelloInfo,
  type Terminal,
} from '@factory-floor/hc-client'
import { eventOf, terminalOf } from './records.ts'
import { HC_PORT_METHODS, type HcEvent, type HcEventData, HcPortError, type HcTerminal } from './port.ts'

/** Every hc method the floor calls: the client's FLOOR_USES and the port's methods. A core lacking one is refused. */
export const HC_SERVICE_USES: readonly string[] = [...new Set<string>([...FLOOR_USES, ...Object.values(HC_PORT_METHODS)])]

export interface HcCore {
  id: string
  name: string
  version: string
}

/** Whether the floor follows a core now, and which. */
export interface HcConnectionState {
  /** a snapshot of a compatible core is in and no gap opened since */
  connected: boolean
  /** the core now followed, or the last one followed (null before the first) */
  core: HcCore | null
  /**
   * On a change to connected: the core is not the one followed before (its id changed). Every address taken from the
   * old core means nothing now: its terminals are gone, and addresses start again.
   */
  coreChanged: boolean
  /** while not connected: why (`no_core`, `closed`, `silent`, `missed`, `incompatible: …`, `connecting`) */
  why: string | null
  /** when this state began (ms since the epoch) */
  since: number
  /** the core socket the floor reaches (or the command, for a spawn transport) */
  endpoint: string
}

/** A fresh snapshot that replaced everything the stream had said. */
export interface HcSnapshot {
  core: HcCore
  seq: number
  terminals: HcTerminal[]
  /** `start` for the first snapshot; else the gap that came before it (`missed`, `closed`, `silent`, `no_core`, …) */
  why: string
  coreChanged: boolean
}

/** What the feed tells its owner, by name: the service emits each one as `hc/<name>`. */
export interface HcFeedChanges {
  /** every event after a snapshot, in order, with the terminal as it is after the event (or as it was, if removed) */
  event: [event: HcEvent, terminal: HcTerminal | undefined]
  created: [terminal: HcTerminal]
  status: [terminal: HcTerminal, data: HcEventData['status']]
  turn: [terminal: HcTerminal, data: HcEventData['turn']]
  finished: [terminal: HcTerminal, data: HcEventData['finished']]
  removed: [address: string, last: HcTerminal | undefined]
  missed: [snapshot: HcSnapshot]
  connection: [state: HcConnectionState]
}

export type HcFeedEmit = <K extends keyof HcFeedChanges>(name: K, ...args: HcFeedChanges[K]) => void

/** One consumer of the shared stream, shaped as the chat track's `HcLike.subscribe` handler (P3 §3.2). */
export interface HcFeedHandlers {
  /** the terminals now, at `seq`: on subscribe once a core is followed, and again after every gap */
  snapshot(terminals: HcTerminal[], seq: number): void
  /** each event after that snapshot */
  event(event: HcEvent): void
  /** the stream is gone; a `snapshot` follows once it is back */
  lost?(why: string): void
}

export interface HcFeedLog {
  info(format: string, ...args: unknown[]): void
  warn(format: string, ...args: unknown[]): void
  error(format: string, ...args: unknown[]): void
}

export interface HcFeedOptions {
  emit: HcFeedEmit
  log: HcFeedLog
  endpoint: string
  /** methods the core must have (default HC_SERVICE_USES) */
  uses?: readonly string[]
  silenceMs?: number
  backoffMs?: { min: number; max: number }
  /** after refusing an incompatible core, how long before looking at the core again (default 30 s) */
  recheckMs?: number
  /** a consumer's handler threw; the feed goes on (default: logged) */
  onListenerError?: (error: unknown) => void
}

interface Consumer {
  on: HcFeedHandlers
  /** it has had a snapshot of the current stream */
  ready: boolean
  gone: boolean
}

/**
 * The one shared view of herdr-core's event stream: it follows the core (hc-client's `followEvents`), holds the
 * terminal table, checks the core against the floor's compatibility gate, and tells each change to its owner (`emit`) and
 * to every consumer. It never starts a core.
 */
export class HcFeed {
  private readonly connection: Pick<HcConnection, 'open' | 'hello' | 'close'>
  private readonly options: HcFeedOptions
  private readonly consumers = new Set<Consumer>()
  private readonly table = new Map<string, HcTerminal>()
  private follower: Follower | null = null
  private recheck: ReturnType<typeof setTimeout> | null = null
  private current: HcConnectionState
  /** the state was told to the owner at least once */
  private told = false
  private seq = 0
  private lastCore: HcCore | null = null
  private gapWhy: string | null = null
  private refused: string | null = null
  private running = false

  constructor(connection: Pick<HcConnection, 'open' | 'hello' | 'close'>, options: HcFeedOptions) {
    this.connection = connection
    this.options = options
    this.current = { connected: false, core: null, coreChanged: false, why: 'connecting', since: Date.now(), endpoint: options.endpoint }
  }

  /** @returns a copy of what the feed knows of its core now. */
  get state(): HcConnectionState {
    return { ...this.current }
  }

  /**
   * The terminals as the stream has them (live and kept-finished ones), empty while no core is followed.
   * @returns a fresh array, in the order the stream gave them.
   */
  terminals(): HcTerminal[] {
    return [...this.table.values()]
  }

  /**
   * @param address - the terminal's hc address.
   * @returns that terminal as the stream has it, or undefined when it is not in the table.
   */
  terminal(address: string): HcTerminal | undefined {
    return this.table.get(address)
  }

  /** @returns the refusal every port call gets while the core is incompatible, else undefined. */
  gate(): HcPortError | undefined {
    return this.refused === null ? undefined : new HcPortError('incompatible', this.refused, { hint: 'update herdr-core to a version the floor supports' })
  }

  /** Begins following the core; a second call does nothing. */
  start(): void {
    if (this.running) return
    this.running = true
    this.follow()
  }

  /** Stops following, and drops every consumer without telling it. A second call does nothing more. */
  stop(): void {
    this.running = false
    if (this.recheck) clearTimeout(this.recheck)
    this.recheck = null
    this.follower?.stop()
    this.follower = null
    for (const consumer of this.consumers) consumer.gone = true
    this.consumers.clear()
  }

  /**
   * One consumer of the shared stream (the chat track's HcLike.subscribe): a snapshot as soon as a core is followed,
   * then its events; after a gap `lost`, then a fresh snapshot.
   * @param on - the consumer's handlers; one that throws goes to `onListenerError` and never ends the feed.
   * @returns the unsubscribe.
   */
  subscribe(on: HcFeedHandlers): () => void {
    const consumer: Consumer = { on, ready: false, gone: false }
    this.consumers.add(consumer)
    // in a microtask, so the caller holds its unsubscribe first; the table then already has any event since
    if (this.current.connected) queueMicrotask(() => {
      if (!consumer.gone && !consumer.ready && this.current.connected) this.hand(consumer)
    })
    return () => {
      consumer.gone = true
      this.consumers.delete(consumer)
    }
  }

  private follow(): void {
    const follow: FollowOptions = {
      ...(this.options.silenceMs !== undefined ? { silenceMs: this.options.silenceMs } : {}),
      ...(this.options.backoffMs !== undefined ? { backoffMs: this.options.backoffMs } : {}),
    }
    this.follower = followEvents(this.connection as HcConnection, {
      snapshot: (terminals, seq, hello) => this.onSnapshot(terminals, seq, hello),
      event: (event, seq) => this.onEvent(event, seq),
      lost: (why) => this.onLost(why),
    }, follow)
  }

  private onSnapshot(terminals: Terminal[], seq: number, hello: HelloInfo): void {
    if (!this.running) return
    try {
      assertCompatible(hello, this.options.uses ?? HC_SERVICE_USES)
    } catch (error) {
      this.refuse(hello, error instanceof Error ? error.message : String(error))
      return
    }
    this.refused = null
    const core: HcCore = { id: hello.core.id, name: hello.core.name, version: hello.version }
    const coreChanged = this.lastCore !== null && this.lastCore.id !== core.id
    this.lastCore = core
    this.table.clear()
    for (const t of terminals) this.table.set(t.address, terminalOf(t))
    this.seq = seq
    // no gap told before it: the first snapshot, or a `missed` that brought its own while the stream went on
    const why = this.gapWhy ?? (this.current.connected ? 'missed' : 'start')
    this.gapWhy = null
    if (!this.current.connected) {
      this.tell({ connected: true, core, coreChanged, why: null })
      this.options.log.info('following hc %s (%s, core %s) at %s: %d terminals', core.version, core.name, core.id, this.options.endpoint, this.table.size)
    }
    this.emit('missed', { core, seq, terminals: this.terminals(), why, coreChanged })
    for (const consumer of this.consumers) this.hand(consumer)
  }

  private onEvent(wire: WireEvent, seq: number | null): void {
    if (!this.running || this.refused !== null) return
    if (seq !== null) this.seq = seq
    const event = eventOf({ ...wire, seq: seq ?? this.seq })
    const address = wire.terminal
    const before = address !== undefined ? this.table.get(address) : undefined
    let after: HcTerminal | undefined
    if (address !== undefined) {
      const raw = this.follower?.table?.get(address)
      if (raw) {
        after = terminalOf(raw as unknown as Terminal)
        this.table.set(address, after)
      } else this.table.delete(address)
    }
    const emit = this.emit
    emit('event', event, after ?? before)
    switch (event.type) {
      case 'created':
        if (after) emit('created', after)
        break
      case 'status':
        if (after) emit('status', after, event.data)
        break
      case 'turn':
        if (after) emit('turn', after, event.data)
        break
      case 'finished':
        if (after) emit('finished', after, event.data)
        break
      case 'removed':
        // a spawn_failed run is `removed` with no `created` first (hc-sandbox spike): nothing to tell
        if (address !== undefined && before) emit('removed', address, before)
        break
      default:
        break
    }
    for (const consumer of this.consumers) {
      if (consumer.ready && !consumer.gone) this.safely(() => consumer.on.event(event))
    }
  }

  private onLost(why: string): void {
    if (!this.running) return
    this.gapWhy = why
    if (this.current.connected || !this.told) {
      const wasConnected = this.current.connected
      this.tell({ connected: false, core: this.lastCore, coreChanged: false, why })
      if (wasConnected) this.options.log.warn('lost hc at %s (%s): following again with backoff', this.options.endpoint, why)
      else this.options.log.warn('no hc at %s (%s): waiting for a core; the floor never starts one', this.options.endpoint, why)
    } else {
      this.current = { ...this.current, why }
    }
    for (const consumer of this.consumers) {
      if (consumer.ready && !consumer.gone) this.safely(() => consumer.on.lost?.(why))
    }
  }

  /**
   * A core the floor cannot serve: stop following it, refuse every call, look again later (a new core may come). The
   * refusal holds until a later snapshot passes the gate: a call made while the floor looks again is still refused.
   */
  private refuse(hello: HelloInfo, why: string): void {
    this.refused = why
    this.follower?.stop()
    this.follower = null
    this.connection.close()
    this.table.clear()
    const core: HcCore = { id: hello.core.id, name: hello.core.name, version: hello.version }
    this.lastCore = core
    this.gapWhy = 'incompatible'
    this.options.log.error('refusing hc at %s: %s', this.options.endpoint, why)
    this.tell({ connected: false, core, coreChanged: false, why: `incompatible: ${why}` })
    for (const consumer of this.consumers) {
      if (consumer.ready && !consumer.gone) this.safely(() => consumer.on.lost?.('incompatible'))
    }
    this.recheck = setTimeout(() => {
      this.recheck = null
      if (!this.running) return
      this.follow()
    }, this.options.recheckMs ?? 30_000)
  }

  private tell(state: Omit<HcConnectionState, 'since' | 'endpoint'>): void {
    this.current = { ...state, since: Date.now(), endpoint: this.options.endpoint }
    this.told = true
    this.emit('connection', this.state)
  }

  /** The owner's emit, guarded: a listener that throws is logged, and the feed goes on. */
  private readonly emit: HcFeedEmit = (name, ...args) => this.safely(() => this.options.emit(name, ...args))

  private hand(consumer: Consumer): void {
    consumer.ready = true
    const terminals = this.terminals()
    const seq = this.seq
    this.safely(() => consumer.on.snapshot(terminals, seq))
  }

  private safely(run: () => void): void {
    try {
      run()
    } catch (error) {
      if (this.options.onListenerError) this.options.onListenerError(error)
      else this.options.log.error('an hc stream consumer failed: %s', error instanceof Error ? error.stack ?? error.message : String(error))
    }
  }
}
