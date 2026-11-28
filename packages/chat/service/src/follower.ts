// The transcript follower (plan P3 C7 step 3): one bound transcript, read-only, decoded and projected as it grows.
//
// - First load: the last `windowBytes` (TRANSCRIPT_WINDOW_BYTES, 16 MiB) of the file, from the first line boundary in
//   that window. Older bytes are decoded only when a page asks for them (`conversation` with a page that reached the
//   first turn held while older bytes exist): the older chunk is decoded by a fresh decoder, renumbered below the
//   window's first seq, and prepended. Nothing older than a context clear inside the window is ever prepended.
// - Then appended bytes only: a poll every `pollMs` (500 ms), sped up by fs.watch when the platform gives one. The poll
//   is the guard; the specs run with the watch off.
// - The file is opened read-only and only ever read. A missing file (Claude writes its transcript at the first prompt)
//   is waited for. Truncation (size below what was read) and rotation (another dev or inode at the path) start over
//   with a new decoder and a new projector, so the history id changes and old cursors answer 409.
// - Every read runs in one serial chain, so a poll, an older-page load and a snapshot never interleave.
import { watch, type FSWatcher } from 'node:fs'
import { open, stat, type FileHandle } from 'node:fs/promises'

import { TRANSCRIPT_WINDOW_BYTES, type TurnChange } from '@factory-floor/chat-model/api'
import type { JournalChange, JournalDecoder, JournalEntry, JournalEvent } from '@factory-floor/chat-model/journal-contract'
import { isHistoryChanged } from '@factory-floor/chat-model/paging'
import { Projector } from '@factory-floor/chat-model/projector'
import type { ConversationResponse } from '@factory-floor/chat-model/protocol'
import type { HarnessReader, TranscriptRef } from '@factory-floor/chat-model/reader'

export const POLL_MS = 500
/** Bytes read per call while catching up on appended bytes. */
export const CHUNK_BYTES = 1024 * 1024
/** At most this many older chunks are decoded for one page request. */
export const OLDER_LOADS_MAX = 4

/** Why the follower's cards changed: `open` is a (re)load of the file from its window, `append` new bytes, `older` a prepend. */
export type FollowReason = 'open' | 'append' | 'older' | 'missing'

export interface FollowerOptions {
  ref: TranscriptRef
  reader: HarnessReader
  windowBytes?: number
  pollMs?: number
  /** Use fs.watch to read sooner than the next poll (default true). */
  watch?: boolean
  chunkBytes?: number
  /** Part of every history id, so that ids of another process never match ours. */
  nonce?: string
  /**
   * The cards changed. On `open` and `missing` the follower has a new projector (a new history): show `newest()`. On
   * `append` and `older` `changes` are the projector's own TurnChanges.
   */
  onChange(reason: FollowReason, changes: readonly TurnChange[]): void
  /** The durable events of each decoded batch of appended (and first-loaded) bytes, in order: send evidence. */
  onEvents?(events: readonly JournalEvent[]): void
  log?(line: string): void
}

/** What a follower knows of its file, for tests and the service log. */
export interface FollowerInfo {
  state: 'waiting' | 'open' | 'stopped'
  path: string
  dev?: number
  ino?: number
  /** Bytes read up to (absolute file offset). */
  offset: number
  /** Where the decoded window starts (absolute file offset, a line start). */
  windowStart: number
  opens: number
  historyId: string
  /** Why the decoder stopped reading (dsh's fail-closed reasons), or null. */
  unavailable: string | null
}

let epochs = 0

function durableOf(changes: readonly JournalChange[]): JournalEvent[] {
  const out: JournalEvent[] = []
  for (const c of changes) {
    if (c.kind === 'settle-assistant') {
      if (c.entry) out.push(c.entry.event)
    } else {
      for (const e of c.entries) if (e.type === 'event') out.push(e.event)
    }
  }
  return out
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function readRange(fh: FileHandle, from: number, to: number): Promise<Buffer> {
  const buf = Buffer.alloc(Math.max(0, to - from))
  let got = 0
  while (got < buf.length) {
    const { bytesRead } = await fh.read(buf, got, buf.length - got, from + got)
    if (bytesRead === 0) break
    got += bytesRead
  }
  return got === buf.length ? buf : buf.subarray(0, got)
}

/** The bytes of [from, to) that start at a line boundary: from `from` itself at offset 0, else after the first newline. */
async function alignedRange(fh: FileHandle, from: number, to: number): Promise<{ start: number; bytes: Buffer } | null> {
  if (from <= 0) return { start: 0, bytes: await readRange(fh, 0, to) }
  const buf = await readRange(fh, from - 1, to)
  const nl = buf.indexOf(0x0a)
  if (nl < 0) return null
  return { start: from + nl, bytes: buf.subarray(nl + 1) }
}

export class TranscriptFollower {
  readonly ref: TranscriptRef
  readonly #reader: HarnessReader
  readonly #opts: FollowerOptions
  readonly #windowBytes: number
  readonly #chunk: number
  readonly #nonce: string
  #fh: FileHandle | null = null
  #dev = 0
  #ino = 0
  #offset = 0
  #windowStart = 0
  #cleared = false
  #opens = 0
  #decoder: JournalDecoder<unknown> | null = null
  #projector: Projector
  #chain: Promise<unknown> = Promise.resolve()
  /** The failure last logged while reads keep failing; null once a read succeeds. */
  #failing: string | null = null
  #timer: ReturnType<typeof setInterval> | undefined
  #watcher: FSWatcher | undefined
  #kicked = false
  #stopped = false
  #started = false
  #unavailable: string | null = null
  readonly ready: Promise<void>
  #resolveReady!: () => void

  constructor(opts: FollowerOptions) {
    this.ref = opts.ref
    this.#reader = opts.reader
    this.#opts = opts
    this.#windowBytes = Math.max(1, opts.windowBytes ?? TRANSCRIPT_WINDOW_BYTES)
    this.#chunk = Math.max(1, opts.chunkBytes ?? CHUNK_BYTES)
    this.#nonce = opts.nonce ?? globalThis.crypto.randomUUID().slice(0, 8)
    this.#projector = this.#newProjector('none')
    this.ready = new Promise((resolve) => { this.#resolveReady = resolve })
  }

  /** Starts reading: the first load now, then the poll (and the watch). Idempotent. */
  start(): this {
    if (this.#started || this.#stopped) return this
    this.#started = true
    // #run logs a failed read; `then` with both arms, because a `finally` would hand that rejection on to nobody
    const ready = () => this.#resolveReady()
    this.#run(() => this.#tick()).then(ready, ready)
    const ms = this.#opts.pollMs ?? POLL_MS
    this.#timer = setInterval(() => this.poll(), ms)
    this.#timer.unref?.()
    return this
  }

  /** Reads whatever is new now (the poll calls it; tests too). Resolves when that read is done. */
  poll(): Promise<void> {
    if (this.#stopped) return Promise.resolve()
    return this.#run(() => this.#tick())
  }

  /** Stops the poll and the watch and closes the file. A stopped follower never reads again. */
  async stop(): Promise<void> {
    if (this.#stopped) return
    this.#stopped = true
    if (this.#timer !== undefined) clearInterval(this.#timer)
    this.#unwatch()
    this.#resolveReady()
    await this.#chain.catch(() => {})
    const fh = this.#fh
    this.#fh = null
    await fh?.close().catch(() => {})
  }

  info(): FollowerInfo {
    return {
      state: this.#stopped ? 'stopped' : this.#fh ? 'open' : 'waiting',
      path: this.ref.path,
      ...(this.#fh ? { dev: this.#dev, ino: this.#ino } : {}),
      offset: this.#offset,
      windowStart: this.#windowStart,
      opens: this.#opens,
      historyId: this.#projector.historyId(),
      unavailable: this.#unavailable,
    }
  }

  historyId(): string { return this.#projector.historyId() }

  /** The newest page's turns (what a `replace` event carries: bounded, unlike the whole window). */
  newest(): ConversationResponse['turns'] { return this.#projector.page().turns }

  /**
   * One page as a ConversationResponse: the newest, or the one before `before`. Decodes older bytes first when the
   * page reached the first turn held while the file has older bytes. `capture` runs in the same step as the page is
   * cut, so what it reads (the service's rev) matches the page. Throws HistoryChangedError for a stale cursor.
   */
  async conversation<T>(
    source: string,
    opts: { before?: string | null; limit?: number },
    capture: () => T,
  ): Promise<{ conversation: ConversationResponse; captured: T }> {
    await this.ready
    return this.#run(async () => {
      for (let loads = 0; ; loads++) {
        const page = this.#projector.page(opts)
        if (!page.needsOlder || loads >= OLDER_LOADS_MAX || !(await this.#loadOlder())) break
      }
      return { conversation: this.#projector.conversation(source, opts), captured: capture() }
    })
  }

  // ---- inside -------------------------------------------------------------------------------------------------------

  /**
   * Runs `fn` after the work before it. A failed read is logged once, not at every poll while it keeps failing, and
   * the next good read says it reads again; a stale cursor is the caller's error, refused and not logged.
   */
  #run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(fn, fn)
    this.#chain = next.then(() => {
      if (this.#failing === null) return
      this.#failing = null
      this.#log('reads again')
    }, (error: unknown) => {
      if (isHistoryChanged(error)) return
      const why = error instanceof Error ? error.message : String(error)
      if (why !== this.#failing) this.#log(`read failed: ${why}`)
      this.#failing = why
    })
    return next
  }

  #log(line: string): void { this.#opts.log?.(`follower ${this.ref.path}: ${line}`) }

  #newProjector(id: string): Projector {
    return new Projector({ historyBase: `${this.#nonce}-${id}-${++epochs}` })
  }

  async #tick(): Promise<void> {
    if (this.#stopped) return
    let st
    try {
      st = await stat(this.ref.path)
    } catch (error) {
      if (!isMissing(error)) throw error
      if (this.#fh) await this.#lose('the file is gone')
      return
    }
    if (!st.isFile()) return
    if (!this.#fh) return this.#openFile('first open')
    if (st.dev !== this.#dev || st.ino !== this.#ino) return this.#openFile('rotated')
    if (st.size < this.#offset) return this.#openFile('truncated')
    if (st.size > this.#offset) return this.#readAppended(st.size)
  }

  async #lose(why: string): Promise<void> {
    this.#log(why)
    const fh = this.#fh
    this.#fh = null
    this.#unwatch()
    await fh?.close().catch(() => {})
    this.#decoder = null
    this.#offset = 0
    this.#windowStart = 0
    this.#projector = this.#newProjector('none')
    this.#opts.onChange('missing', [])
  }

  async #openFile(why: string): Promise<void> {
    const old = this.#fh
    this.#fh = null
    this.#unwatch()
    await old?.close().catch(() => {})
    let fh: FileHandle
    try {
      fh = await open(this.ref.path, 'r')
    } catch (error) {
      if (isMissing(error)) return
      throw error
    }
    if (this.#stopped) { await fh.close().catch(() => {}); return }
    const st = await fh.stat()
    this.#fh = fh
    this.#dev = st.dev
    this.#ino = st.ino
    this.#opens += 1
    this.#cleared = false
    this.#unavailable = null
    if (this.#opens > 1) this.#log(why)
    const decoder = this.#reader.createDecoder(undefined, this.ref)
    this.#decoder = decoder
    this.#projector = this.#newProjector(`${st.dev}:${st.ino}`)
    const range = await alignedRange(fh, Math.max(0, st.size - this.#windowBytes), st.size)
    const start = range?.start ?? st.size
    this.#windowStart = start
    this.#offset = st.size
    const changes = range ? decoder.feed(range.bytes) : []
    if (changes.some((c) => c.kind === 'replace')) this.#cleared = true
    this.#checkUnavailable()
    this.#projector.applyAll(changes, start > 0 && !this.#cleared)
    this.#watchFile()
    this.#opts.onChange('open', [])
    const events = durableOf(changes)
    if (events.length > 0) this.#opts.onEvents?.(events)
  }

  async #readAppended(size: number): Promise<void> {
    const fh = this.#fh
    const decoder = this.#decoder
    if (!fh || !decoder) return
    while (this.#offset < size && !this.#stopped) {
      const bytes = await readRange(fh, this.#offset, Math.min(size, this.#offset + this.#chunk))
      if (bytes.length === 0) break
      this.#offset += bytes.length
      const changes = decoder.feed(bytes)
      if (changes.length === 0) continue
      if (changes.some((c) => c.kind === 'replace')) this.#cleared = true
      this.#checkUnavailable()
      const turnChanges = this.#projector.applyAll(changes)
      if (turnChanges.length > 0) this.#opts.onChange('append', turnChanges)
      const events = durableOf(changes)
      if (events.length > 0) this.#opts.onEvents?.(events)
    }
  }

  /** Decodes the chunk before the window and prepends it. False when there is nothing older to load. */
  async #loadOlder(): Promise<boolean> {
    const fh = this.#fh
    const end = this.#windowStart
    if (!fh || end <= 0 || this.#cleared) {
      this.#projector.window.hasMore = false
      return false
    }
    const range = await alignedRange(fh, Math.max(0, end - this.#windowBytes), end)
    if (!range) {
      // one line longer than the window: it cannot be shown, and neither can anything before it
      this.#projector.window.hasMore = false
      return false
    }
    const decoder = this.#reader.createDecoder(undefined, this.ref)
    let older: JournalEvent[] = []
    let clearedOlder = false
    for (const change of [...decoder.feed(range.bytes), ...decoder.finish()]) {
      if (change.kind === 'replace') {
        // a clear inside the older chunk: what came before it is another history
        older = durableOf([change])
        clearedOlder = true
      } else {
        older.push(...durableOf([change]))
      }
    }
    older.sort((a, b) => a.seq - b.seq)
    let low = 0
    for (const e of this.#projector.window.entries) if (e.type === 'event' && e.event.seq < low) low = e.event.seq
    const entries: JournalEntry[] = older.map((event, i) => ({ type: 'event', event: { ...event, seq: low - older.length + i } as JournalEvent }))
    this.#windowStart = range.start
    if (clearedOlder) this.#cleared = true
    const hasMore = range.start > 0 && !clearedOlder
    const turnChanges = this.#projector.apply({ kind: 'prepend', entries }, hasMore)
    // a prepend widens what the server holds, not what a page shows: only a replace (the boundary turn changed) is news
    const shown = turnChanges.filter((c) => c.verb !== 'prepend')
    if (shown.length > 0) this.#opts.onChange('older', shown)
    return true
  }

  #checkUnavailable(): void {
    const why = (this.#decoder as { unavailable?: () => unknown } | null)?.unavailable?.()
    if (typeof why === 'string' && why !== this.#unavailable) {
      this.#unavailable = why
      this.#log(`decoder stopped: ${why}`)
    }
  }

  #watchFile(): void {
    if (this.#opts.watch === false || this.#watcher) return
    try {
      this.#watcher = watch(this.ref.path, { persistent: false }, () => this.#kick())
      this.#watcher.on('error', () => this.#unwatch())
    } catch {
      this.#watcher = undefined
    }
  }

  #unwatch(): void {
    try { this.#watcher?.close() } catch { /* already closed */ }
    this.#watcher = undefined
  }

  /** A watch event: read soon, once, however many events came. */
  #kick(): void {
    if (this.#kicked || this.#stopped) return
    this.#kicked = true
    setTimeout(() => {
      this.#kicked = false
      void this.poll()
    }, 20).unref?.()
  }
}
