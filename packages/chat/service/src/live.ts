// LiveTail (N3 spike): the page's live preview of an answer still being written. Claude Code writes a text block to its
// transcript only when the block ends (L1), so while a long answer streams the page had nothing to show. While the
// worker works and at least one page follows it, this reads the terminal's visible screen through hc
// (`terminal.read`, lines 0: never the history) every `pollMs`, asks the reader for the answer drawn there, and hands
// the page a `live` event when that text changed. It is cleared as soon as the transcript holds the same text (its turn
// landed), and `holdMs` after the worker stopped working when it never did.
//
// Cost: one hc call per `pollMs` per working worker with a page open; nothing while idle or unfollowed. The text is a
// preview only: never typed, never stored, never turned into a turn.
//
// N3b: the service starts a LiveTail only for a worker that opted in (the `floor.chat.live` label, service.ts), and
// every text it hands out (the event and `shown`, which snapshot.live carries) has been through redactLive
// (./live-redact.ts: known secret shapes masked, then capped). The raw screen text stays inside this class, for the
// change test and the landed match only, and so do the sticky lines (FXR): a line masked on one poll is masked again on
// the next while it starts the same way, so a value finished and no longer matching any rule does not show then.
import type { LivePreview } from '@factory-floor/chat-model/api'

import { LIVE_PREVIEW_MAX, redactLive, type StickyLine } from './live-redact.ts'

/** At most this many sticky lines are kept (FXR): the oldest go first. */
const STICKY_MAX = 256

export interface LiveOptions {
  /** Read the screen this often while the worker works and a page follows it (1000 ms). 0 turns the preview off. */
  pollMs?: number
  /** How long a preview the transcript never took stays after the worker stopped working (3000 ms). */
  holdMs?: number
  /** One screen read's timeout (2000 ms). */
  readTimeoutMs?: number
  /** The preview's length cap after redaction, in characters (LIVE_PREVIEW_MAX, 2000). */
  maxChars?: number
}

export interface LiveTailHost {
  /** hc terminal.read of the visible screen: its text. */
  read(timeoutMs: number): Promise<string>
  /** The reader's answer on that screen, or null; `previous` is the raw answer showing now (its head may have scrolled off). */
  answer(screen: string, previous: string | null): string | null
  /** The newest assistant text the transcript holds now, or null. */
  landed(): string | null
  emit(live: LivePreview | null): void
  now(): number
  log(line: string): void
}

export const LIVE_POLL_MS = 1_000
export const LIVE_HOLD_MS = 3_000
export const LIVE_READ_TIMEOUT_MS = 2_000

/** Letters and digits only, lower case: what survives the harness's Markdown drawing and the screen's wrapping. */
function bare(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Whether the transcript already holds what the screen shows: the newest assistant text contains the screen text's
 * last 200 letters and digits (the screen may show only the end of a long block).
 */
export function screenTextLanded(shown: string, landed: string | null | undefined): boolean {
  const s = bare(shown)
  if (s === '') return true
  if (!landed) return false
  return bare(landed).includes(s.slice(-200))
}

/**
 * The screen's width as its longest line (Claude's input box rules span it), for the redaction's wrap test: the
 * reader strips a 2-column indent, so an answer line of `width - 2` was hard-wrapped.
 */
function screenWidth(screen: string): number {
  let width = 0
  for (const line of screen.split('\n')) width = Math.max(width, [...line].length)
  return width
}

export class LiveTail {
  readonly #host: LiveTailHost
  readonly #pollMs: number
  readonly #holdMs: number
  readonly #readTimeoutMs: number
  readonly #maxChars: number
  #timer: ReturnType<typeof setTimeout> | undefined
  #hold: ReturnType<typeof setTimeout> | undefined
  /** What the page shows: redacted and capped. */
  #shown: LivePreview | null = null
  /** The reader's answer as the screen had it, never handed out: for the change test and the landed match. */
  #raw: string | null = null
  /** Lines masked on earlier polls (FXR): kept masked while their start stays the same. Never handed out. */
  #sticky = new Map<string, StickyLine>()
  #polling = false
  #reading = false
  #stopped = false
  #reads = 0
  #failures = 0
  #changes = 0
  #redactions = 0
  #since = 0

  constructor(host: LiveTailHost, opts: LiveOptions = {}) {
    this.#host = host
    this.#pollMs = opts.pollMs ?? LIVE_POLL_MS
    this.#holdMs = opts.holdMs ?? LIVE_HOLD_MS
    this.#readTimeoutMs = opts.readTimeoutMs ?? LIVE_READ_TIMEOUT_MS
    this.#maxChars = opts.maxChars ?? LIVE_PREVIEW_MAX
  }

  get shown(): LivePreview | null { return this.#shown }
  get polling(): boolean { return this.#polling }
  /** For tests and the receipt: screen reads made, failed, preview changes handed out, spans redacted in them. */
  get counts(): { reads: number; failures: number; changes: number; redactions: number } {
    return { reads: this.#reads, failures: this.#failures, changes: this.#changes, redactions: this.#redactions }
  }

  /** The worker works and a page follows it: read the screen now and every pollMs. */
  working(): void {
    if (this.#stopped || this.#pollMs <= 0 || this.#polling) return
    this.#polling = true
    this.#since = this.#host.now()
    if (this.#hold !== undefined) {
      clearTimeout(this.#hold)
      this.#hold = undefined
    }
    void this.#tick()
  }

  /** The worker stopped working: no more reads; a preview the transcript never took goes after holdMs. */
  settled(): void {
    if (this.#polling) this.#endPolling()
    if (this.#shown === null || this.#hold !== undefined || this.#stopped) return
    this.#hold = setTimeout(() => {
      this.#hold = undefined
      this.#set(null)
    }, this.#holdMs)
    this.#hold.unref?.()
  }

  /** The transcript changed: a preview it now holds is cleared at once. */
  transcriptChanged(): void {
    if (this.#raw !== null && screenTextLanded(this.#raw, this.#host.landed())) this.#set(null)
  }

  /** No page follows the worker any more, or it is gone: stop, and forget the preview without an event. */
  stop(): void {
    if (this.#polling) this.#endPolling()
    if (this.#hold !== undefined) clearTimeout(this.#hold)
    this.#hold = undefined
    this.#shown = null
    this.#raw = null
    this.#sticky.clear()
    this.#stopped = true
  }

  #endPolling(): void {
    this.#polling = false
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
    const seconds = Math.max(0, (this.#host.now() - this.#since) / 1000)
    this.#host.log(`live: ${this.#reads} screen reads (${this.#failures} failed) in ${seconds.toFixed(1)} s of polling, ${this.#changes} preview changes so far, ${this.#redactions} spans redacted`)
  }

  async #tick(): Promise<void> {
    if (!this.#polling || this.#reading) return
    this.#reading = true
    try {
      this.#reads += 1
      const screen = await this.#host.read(this.#readTimeoutMs)
      if (!this.#polling) return
      const text = this.#host.answer(screen, this.#raw)
      if (text === null || screenTextLanded(text, this.#host.landed())) this.#set(null)
      else if (this.#raw !== text) this.#set(text, screenWidth(screen) - 2)
    } catch (error) {
      this.#failures += 1
      if (this.#failures === 1 || this.#failures % 30 === 0) {
        this.#host.log(`live: screen read failed (${this.#failures} so far): ${error instanceof Error ? error.message : String(error)}`)
      }
    } finally {
      this.#reading = false
      if (this.#polling) {
        this.#timer = setTimeout(() => void this.#tick(), this.#pollMs)
        this.#timer.unref?.()
      }
    }
  }

  /** Takes the reader's raw text (or null), and hands the page its redacted, capped form when that changed. */
  #set(raw: string | null, wrapCols?: number): void {
    if (raw === null && this.#raw === null) return
    this.#raw = raw
    if (raw === null) {
      this.#shown = null
    } else {
      const { text, redactions, sticky } = redactLive(raw, {
        maxChars: this.#maxChars,
        sticky: [...this.#sticky.values()],
        ...(wrapCols !== undefined && wrapCols > 0 ? { wrapCols } : {}),
      })
      for (const line of sticky) {
        const id = `${line.col}\u0000${line.head}`
        this.#sticky.delete(id)
        this.#sticky.set(id, line)
      }
      while (this.#sticky.size > STICKY_MAX) this.#sticky.delete(this.#sticky.keys().next().value!)
      if (this.#shown?.text === text) return
      this.#redactions += redactions
      this.#shown = { text, at: this.#host.now() }
    }
    this.#changes += 1
    this.#host.emit(this.#shown)
  }
}
