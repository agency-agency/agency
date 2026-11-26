// The only view of hc that chat code needs (plan P3 §3.2, written by C0). Every chat package takes an HcLike. There is
// one hc client (orchestrator resolution 15): the floor's hc service is adapted to it by C9 (hcAdapter(ctx.hc)), and a
// process of its own uses hcLikeOf(connectHc()) from @factory-floor/chat/hc-like; both ride @factory-floor/hc-client.
//
// Checked on 26 Nov 2026 against herdr-core v0.1.22 `schema/hc.openrpc.json` (components.schemas Terminal, Status,
// Foreground; info.version 0.1.22, identical to `released.openrpc.json` for these three) and `schema/README.md`
// ("Events"). The schema won over the plan's draft text in these places:
//   1. A terminal is named by `address` (`t7`, or `rohan/t7` on an added machine). The plan said `id`; the record has
//      no `id` field. (WorkerCard.id and WorkerProbe.id in api.ts and reader.ts are ours and hold this address.)
//   2. There is no `finished: {reason, code}` object. A record has `state` ('live' | 'finished') and the top-level
//      fields `reason`, `exit_code`, `signal` and `finished_ms`.
//   3. `name`, `pid`, `reason`, `exit_code`, `signal`, `finished_ms` and `status_ms` can be null.
//   4. `address`, `labels`, `argv`, `cwd` and `state` are always present (schema `required`), so they are required
//      here. The other required fields (`created_ms`, `screen`, `cols`, `rows`) chat does not read; they stay optional.
//   5. Inside a Status record `state` is required; `kind` and `progress` can be null.
//   6. A `foreground` value, when not null, always has all four of `pid`, `name`, `argv` and `cwd`.
//   7. Added schema fields chat reads: `status_ms`, `reported`, `records`, `parent`, `template`, `created_ms`.
//   8. An event notification is `{seq, type, terminal, data}`; `seq` is always there, `terminal` is absent on doc
//      events. HcEventDataMap records each event's `data` as the README's table gives it.
//   9. HcCallError gains the optional `hint` that every hc error carries next to `data.kind`.

/** One OSC 7501 record. The words are the program's own; hc translates nothing. */
export interface HcStatus {
  /** idle, working, done, blocked or error (a program may say other words). */
  state: string
  /** permission, question or auth: blocked only, when the program said. */
  kind?: string | null
  msg?: string
  /** 0..100, working or blocked, when the program said. */
  progress?: number | null
  app?: string
  title?: string
}

/** What runs in the terminal now: the foreground process group's leader and its folder. */
export interface HcForeground {
  pid: number
  name: string
  argv: string[]
  cwd: string
}

/** A `Terminal` record of `terminal.list`, `terminal.get`, `events.subscribe` and the `created` event. */
export interface HcTerminalLike {
  /** `t7`: this terminal forever on this core; `rohan/t7` for a terminal on an added machine. */
  address: string
  name?: string | null
  /** The launch folder; `foreground.cwd` is where it is now. */
  cwd: string
  argv: string[]
  /** 'live' or 'finished'. */
  state: string
  pid?: number | null
  title?: string
  /** Goes up each time the status leaves `working`. */
  turn?: number
  labels: Record<string, string>
  /** The root 7501 record; null if the program never said, or after it exited. */
  status?: HcStatus | null
  /** When `status` last changed, ms since the epoch; null if the program never said. */
  status_ms?: number | null
  /** Whether the program ever sent a 7501 report. */
  reported?: boolean
  /** Other 7501 records by id. */
  records?: Record<string, HcStatus>
  /** null once the terminal has finished. */
  foreground?: HcForeground | null
  /** Why the program ended or is pending: exited, killed, server_stop, host_shutdown, signaled, holder_lost, ... */
  reason?: string | null
  exit_code?: number | null
  signal?: number | null
  finished_ms?: number | null
  created_ms?: number
  /** The terminal that started this one (`t3`). */
  parent?: string | null
  template?: string | null
  [k: string]: unknown
}

/** The event types of schema/README.md "Events" (v0.1.22); `doc` events carry no `terminal`. */
export type HcEventType =
  | 'created' | 'lost' | 'restarted' | 'keep' | 'finished' | 'removed' | 'status' | 'turn' | 'title' | 'labels'
  | 'size' | 'foreground' | 'doc' | (string & {})

/** The `data` of each event, and how to apply it to a snapshot, as schema/README.md "Events" gives them. */
export interface HcEventDataMap {
  /** add it */
  created: HcTerminalLike
  /** a kept terminal stays live: set these, clear `pid`, drop `foreground` */
  lost: { reason: string | null; exit_code: number | null; signal: number | null; finished_ms: null }
  /** replace it */
  restarted: HcTerminalLike
  keep: { keep: boolean }
  /** set `state: 'finished'` and these, drop `foreground`; a `status` event clears the status just before */
  finished: { reason: string | null; exit_code: number | null; signal: number | null; finished_ms: number | null }
  /** drop it */
  removed: Record<string, never>
  /** replace all three */
  status: { status: HcStatus | null; records: Record<string, HcStatus>; reported: boolean }
  /** the turn counter after a turn ended, and the word it ended on */
  turn: { turn: number; state: string }
  title: { title: string }
  /** all labels now; `record` when the terminal newly matches the subscription's label filter */
  labels: { labels: Record<string, string>; record?: HcTerminalLike }
  size: { cols: number; rows: number }
  foreground: HcForeground | null
  /** no value: call `doc.get` */
  doc: { name: string; version: number }
}

export interface HcEventLike {
  type: HcEventType
  /** The terminal's address; absent on doc events. */
  terminal?: string
  seq: number
  data?: unknown
  /** Set on changes from an added machine (this core's name for it). */
  machine?: string
  [k: string]: unknown
}

/** A failed `call`. `uncertain` means the outcome is unknown (a timeout or a lost connection after the write). */
export interface HcCallError extends Error {
  /** The stable `data.kind` (not_found, finished, blocked, status_mismatch, ...). */
  kind?: string
  hint?: string
  uncertain: boolean
}

export interface HcLike {
  call<T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T>
  /** Re-subscribes itself; calls `snapshot` again after any gap (a `missed` notification or a reconnect). */
  subscribe(h: {
    snapshot(terminals: HcTerminalLike[], seq: number): void
    event(ev: HcEventLike): void
    lost?(why: string): void
  }): () => void
}
