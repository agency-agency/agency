// A minimal transcript follower for the end-to-end runs: it polls one file read-only, feeds only the appended bytes
// to a reader's decoder and keeps the journal window. ChatService (C7) has the real follower (fs.watch with a poll
// fallback, windowed first load, rotation); this one exists so the package run needs nothing but the packages.
import { open, stat } from 'node:fs/promises'
import type { JournalChange, JournalDecoder, JournalEvent, JournalEventMap, JournalEventType } from '@factory-floor/chat-model/journal-contract'
import { JournalWindow } from '@factory-floor/chat-model/journal-contract'

export interface FollowerOptions {
  path: string
  decoder: Pick<JournalDecoder<unknown>, 'feed'>
  /** each durable event, in journal order, once */
  onEvent?: (event: JournalEvent) => void
  pollMs?: number
}

export class TranscriptFollower {
  readonly window = new JournalWindow()
  /** every durable event seen, in order (a replace keeps the earlier ones: the run asserts on all of them) */
  readonly events: JournalEvent[] = []
  private offset = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private busy = false
  private stopped = false
  bytes = 0
  reads = 0

  private readonly options: FollowerOptions

  constructor(options: FollowerOptions) {
    this.options = options
  }

  start(): void {
    if (this.timer || this.stopped) return
    this.timer = setInterval(() => void this.poll(), this.options.pollMs ?? 50)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Reads whatever was appended since the last read. Safe to call at any time; one read runs at once. */
  async poll(): Promise<void> {
    if (this.busy || this.stopped) return
    this.busy = true
    try {
      let size: number
      try { size = (await stat(this.options.path)).size } catch { return }
      if (size <= this.offset) return
      const file = await open(this.options.path, 'r')
      try {
        const length = size - this.offset
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await file.read(buffer, 0, length, this.offset)
        this.offset += bytesRead
        this.bytes += bytesRead
        this.reads += 1
        for (const change of this.options.decoder.feed(buffer.subarray(0, bytesRead))) this.apply(change)
      } finally {
        await file.close()
      }
    } finally {
      this.busy = false
    }
  }

  private apply(change: JournalChange): void {
    this.window.apply(change)
    const durable: JournalEvent[] = []
    if (change.kind === 'settle-assistant') {
      if (change.entry) durable.push(change.entry.event)
    } else {
      for (const entry of change.entries) if (entry.type === 'event') durable.push(entry.event)
    }
    for (const event of durable) {
      this.events.push(event)
      this.options.onEvent?.(event)
    }
  }

  /** The durable events of one type, as their data. */
  of<K extends JournalEventType>(type: K): JournalEventMap[K][] {
    return this.events.filter((e) => e.type === type).map((e) => e.data as JournalEventMap[K])
  }
}
