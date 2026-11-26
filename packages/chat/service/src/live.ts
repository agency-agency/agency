// LiveTail (N3 spike): the page's live preview of an answer still being written. Claude Code writes a text block to its
// transcript only when the block ends (L1), so while a long answer streams the page had nothing to show. While the
// worker works and at least one page follows it, this reads the terminal's visible screen through hc
// (`terminal.read`, lines 0: never the history) every `pollMs`, asks the reader for the answer drawn there, and hands
// the page a `live` event when that text changed. It is cleared as soon as the transcript holds the same text (its turn
// landed), and `holdMs` after the worker stopped working when it never did.
//
// Cost: one hc call per `pollMs` per working worker with a page open; nothing while idle or unfollowed. The text is a
// preview only: never typed, never stored, never turned into a turn.
import type { LivePreview } from '@factory-floor/chat-model/api'

export interface LiveOptions {
  /** Read the screen this often while the worker works and a page follows it (1000 ms). 0 turns the preview off. */
  pollMs?: number
  /** How long a preview the transcript never took stays after the worker stopped working (3000 ms). */
  holdMs?: number
  /** One screen read's timeout (2000 ms). */
  readTimeoutMs?: number
}

export interface LiveTailHost {
  /** hc terminal.read of the visible screen: its text. */
  read(timeoutMs: number): Promise<string>
  /** The reader's answer on that screen, or null; `continuing` while a preview shows (its head may have scrolled off). */
  answer(screen: string, continuing: boolean): string | null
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

export class LiveTail {
  readonly #host: LiveTailHost
  readonly #pollMs: number
  readonly #holdMs: number
  readonly #readTimeoutMs: number
  #timer: ReturnType<typeof setTimeout> | undefined
  #hold: ReturnType<typeof setTimeout> | undefined
  #shown: LivePreview | null = null
  #polling = false
  #reading = false
  #stopped = false
  #reads = 0
  #failures = 0
  #changes = 0
  #since = 0

  constructor(host: LiveTailHost, opts: LiveOptions = {}) {
    this.#host = host
    this.#pollMs = opts.pollMs ?? LIVE_POLL_MS
    this.#holdMs = opts.holdMs ?? LIVE_HOLD_MS
    this.#readTimeoutMs = opts.readTimeoutMs ?? LIVE_READ_TIMEOUT_MS
  }

  get shown(): LivePreview | null { return this.#shown }
  get polling(): boolean { return this.#polling }
  /** For tests and the receipt: screen reads made, failed, and preview changes handed out. */
  get counts(): { reads: number; failures: number; changes: number } {
    return { reads: this.#reads, failures: this.#failures, changes: this.#changes }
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
    if (this.#shown !== null && screenTextLanded(this.#shown.text, this.#host.landed())) this.#set(null)
  }

  /** No page follows the worker any more, or it is gone: stop, and forget the preview without an event. */
  stop(): void {
    if (this.#polling) this.#endPolling()
    if (this.#hold !== undefined) clearTimeout(this.#hold)
    this.#hold = undefined
    this.#shown = null
    this.#stopped = true
  }

  #endPolling(): void {
    this.#polling = false
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
    const seconds = Math.max(0, (this.#host.now() - this.#since) / 1000)
    this.#host.log(`live: ${this.#reads} screen reads (${this.#failures} failed) in ${seconds.toFixed(1)} s of polling, ${this.#changes} preview changes so far`)
  }

  async #tick(): Promise<void> {
    if (!this.#polling || this.#reading) return
    this.#reading = true
    try {
      this.#reads += 1
      const screen = await this.#host.read(this.#readTimeoutMs)
      if (!this.#polling) return
      const text = this.#host.answer(screen, this.#shown !== null)
      if (text === null || screenTextLanded(text, this.#host.landed())) this.#set(null)
      else if (this.#shown?.text !== text) this.#set({ text, at: this.#host.now() })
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

  #set(live: LivePreview | null): void {
    if (live === null && this.#shown === null) return
    this.#shown = live
    this.#changes += 1
    this.#host.emit(live)
  }
}
