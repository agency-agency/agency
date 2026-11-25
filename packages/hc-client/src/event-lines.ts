// Derived from herdrdev/herdr-app@3e6d564 (Apache-2.0), src/hc.rs
// Changed: Rust EventLines::{new,push,apply,live,take_seen} ported to TypeScript, plus `message()` for a line already parsed; `live_for` (other machines' parent names) left out.
/**
 * Event streams are lines, and DATA frame boundaries can fall anywhere in a line. EventLines keeps
 * every terminal the stream describes as the core has them: the snapshot of `events.subscribe`, then
 * each event applied by the table of herdr-core schema/README.md (Events), a `missed` replacing
 * everything. Events not newer than the snapshot (or the last `missed`) are already in it.
 */

type Rec = Record<string, unknown>

const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What a push changed. */
export interface Pushed {
  /** a document changed, or events were missed: read the documents again */
  docs: boolean
  terminals: boolean
}

export class EventLines {
  private pending: Uint8Array = new Uint8Array(0)
  /** the last event applied: older ones were in the snapshot */
  private seq: number
  /** every terminal the stream describes, in its order */
  private terminals: Rec[]
  /**
   * each terminal's highest `herdr.seen` among the label changes since the last `takeSeen`:
   * `terminals` keeps only the last, which may hide a write of ours under a later, lower one
   */
  private seen = new Map<string, number>()
  /** a fresh snapshot replaced the terminals since the last `takeSeen` */
  private resynced: boolean

  /** From `events.subscribe`'s reply: its `seq` and `terminals`. */
  constructor(snapshot: { seq?: unknown; terminals?: unknown } = {}) {
    this.terminals = Array.isArray(snapshot.terminals) ? snapshot.terminals.filter(isRec).map((t) => ({ ...t })) : []
    this.seq = typeof snapshot.seq === 'number' ? snapshot.seq : 0
    this.resynced = snapshot.terminals !== undefined
  }

  /** The sequence number of the last event applied (or of the snapshot). */
  get lastSeq(): number {
    return this.seq
  }

  /** The `herdr.seen` values that went by, and whether a snapshot replaced everything. */
  takeSeen(): [Map<string, number>, boolean] {
    const out: [Map<string, number>, boolean] = [this.seen, this.resynced]
    this.seen = new Map()
    this.resynced = false
    return out
  }

  /** The live terminals, as `terminal.list` puts them. */
  live(): Rec[] {
    return this.terminals.filter((t) => t['state'] === 'live')
  }

  /** Every terminal the stream describes, finished ones included. */
  all(): Rec[] {
    return [...this.terminals]
  }

  get(address: string): Rec | undefined {
    return this.terminals.find((t) => t['address'] === address)
  }

  /** Bytes of the stream: complete lines are applied, a partial tail is kept. */
  push(bytes: Uint8Array): Pushed {
    const joined = new Uint8Array(this.pending.length + bytes.length)
    joined.set(this.pending)
    joined.set(bytes, this.pending.length)
    const pushed: Pushed = { docs: false, terminals: false }
    let start = 0
    for (let at = joined.indexOf(0x0a); at !== -1; at = joined.indexOf(0x0a, start)) {
      let line: unknown = null
      try {
        line = JSON.parse(new TextDecoder().decode(joined.subarray(start, at)))
      } catch {
        // a line that is not JSON changes nothing here (the event stream reader resyncs on it)
      }
      start = at + 1
      const one = this.message(line)
      pushed.docs ||= one.docs
      pushed.terminals ||= one.terminals
    }
    this.pending = joined.slice(start)
    return pushed
  }

  /** One JSON-RPC line of the stream, already parsed. */
  message(line: unknown): Pushed {
    const pushed: Pushed = { docs: false, terminals: false }
    if (!isRec(line)) return pushed
    const p = isRec(line['params']) ? line['params'] : {}
    if (line['method'] === 'missed') {
      this.terminals = Array.isArray(p['terminals']) ? p['terminals'].filter(isRec).map((t) => ({ ...t })) : []
      if (typeof p['seq'] === 'number') this.seq = p['seq']
      this.resynced = true
      return { docs: true, terminals: true }
    }
    if (line['method'] === 'event') {
      const seq = typeof p['seq'] === 'number' ? p['seq'] : undefined
      if (seq !== undefined && seq <= this.seq) return pushed
      if (seq !== undefined) this.seq = seq
      if (p['type'] === 'doc') pushed.docs = true
      else pushed.terminals = this.apply(p)
    }
    return pushed
  }

  private noteSeen(address: unknown, labels: unknown): void {
    if (typeof address !== 'string' || !isRec(labels)) return
    const value = labels['herdr.seen']
    if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) return
    this.seen.set(address, Math.max(this.seen.get(address) ?? 0, Number(value)))
  }

  /** One event's change to the terminal it names. */
  private apply(p: Rec): boolean {
    const kind = typeof p['type'] === 'string' ? p['type'] : ''
    const address = p['terminal']
    const data = isRec(p['data']) ? p['data'] : {}
    if (kind === 'created' || kind === 'restarted' || kind === 'labels') this.noteSeen(address, data['labels'])
    const at = this.terminals.findIndex((t) => t['address'] === address)
    const whole = kind === 'created' || kind === 'restarted' ? data : kind === 'labels' && isRec(data['record']) ? data['record'] : undefined
    if (whole) {
      if (at === -1) this.terminals.push({ ...whole })
      else this.terminals[at] = { ...whole }
      return true
    }
    // a terminal this stream does not know (a spawn_failed run is `removed` with no `created` first)
    if (at === -1) return false
    if (kind === 'removed') {
      this.terminals.splice(at, 1)
      return true
    }
    const t = this.terminals[at]!
    const set = (keys: string[]) => {
      for (const k of keys) t[k] = data[k] ?? null
    }
    switch (kind) {
      case 'finished':
      case 'lost':
        set(['reason', 'exit_code', 'signal', 'finished_ms'])
        t['state'] = kind === 'lost' ? 'live' : 'finished'
        if (kind === 'lost') t['pid'] = null
        delete t['foreground']
        return true
      case 'status':
        set(['status', 'records', 'reported'])
        return true
      case 'turn':
        set(['turn'])
        return true
      case 'title':
        set(['title'])
        return true
      case 'labels':
        set(['labels'])
        return true
      case 'keep':
        set(['keep'])
        return true
      case 'size':
        set(['cols', 'rows'])
        return true
      case 'foreground':
        t['foreground'] = isRec(p['data']) ? { ...p['data'] } : null
        return true
      default:
        return false
    }
  }
}
