// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/connection.ts
// Changed: HcError lives in errors.ts and carries `uncertain`; per-method timeouts; `$/cancelRequest` on an AbortSignal; a 1 MiB bonus credit on event channels; a transport may name why it failed (`no_core`); optional params; a channel handler that throws is handed to `onHandlerError` and never ends the line.
/**
 * One framed connection to herdr-core (`hc`). It goes over a transport: by default straight to the
 * core's socket (transport-socket.ts, which never starts a core), else `herdr-core connect`
 * (transport-spawn.ts).
 *
 * The protocol (herdr-core schema/README.md, generation 1): a `hello` line in plain JSON-RPC
 * switches the connection to framed mode, where every frame is
 * `[channel u32 LE][kind u8][len u32 LE][payload]`. Channel 0 carries JSON-RPC both ways and its
 * calls run side by side; `terminal.attach` and `events.subscribe` answer with a channel of their
 * own, which carries the stream (raw terminal bytes, or one JSON-RPC notification per line).
 */

import { HcError, HcReplyError } from './errors.ts'
import type { HcMethod, HcMethods } from './hc-api.generated.ts'

export { HcError, HcReplyError } from './errors.ts'

export type HcStreamMethod = "terminal.attach" | "events.subscribe";

export const HC_GENERATION = 1;
const DEFAULT_TIMEOUT_MS = 10_000;
const HELLO_TIMEOUT_MS = 10_000;
const HEADER_BYTES = 9;
/** hc's own ceiling for one frame's payload, and for the plain hello line before framing */
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
/** what an event channel is credited on top of hc's 256 KiB window right after subscribe (herdr-app does the same) */
export const EVENT_BONUS_CREDIT = 1024 * 1024;

export const FRAME_DATA = 0;
export const FRAME_CREDIT = 1;
export const FRAME_CLOSE = 2;
export const FRAME_RESIZE = 3;
export const FRAME_FOCUS = 4;
export const FRAME_FACTS = 5;
/**
 * Reply bytes the viewer's terminal made itself (a query's answer), not anyone typing: hc passes
 * them to the program as DATA but does not count them as the viewer's activity. Only on a stream
 * both ends confirmed it for (`Channel.automaticInput`): a core that does not know the kind drops
 * the frame, and the bytes with it.
 */
export const FRAME_AUTOMATIC_INPUT = 6;
/** The hello feature a core names when it takes FRAME_AUTOMATIC_INPUT. */
export const AUTOMATIC_INPUT_FEATURE = "automatic_input";

export function encodeFrame(channel: number, kind: number, payload: Uint8Array | string): Uint8Array {
  const body = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  const frame = new Uint8Array(HEADER_BYTES + body.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, channel, true);
  frame[4] = kind;
  view.setUint32(5, body.length, true);
  frame.set(body, HEADER_BYTES);
  return frame;
}

export interface Frame { channel: number; kind: number; payload: Uint8Array }

/**
 * A length past
 * hc's ceiling cannot be a frame of this protocol: `onInvalid` hears it once and the reader stops.
 */
export function makeFrameReader(onFrame: (frame: Frame) => void, onInvalid: (reason: string) => void): (chunk: Uint8Array) => void {
  let pending = new Uint8Array(0);
  let failed = false;
  return (chunk) => {
    if (failed) return;
    let buffer: Uint8Array;
    if (pending.length === 0) buffer = chunk;
    else {
      buffer = new Uint8Array(pending.length + chunk.length);
      buffer.set(pending);
      buffer.set(chunk, pending.length);
    }
    let offset = 0;
    while (buffer.length - offset >= HEADER_BYTES) {
      const view = new DataView(buffer.buffer, buffer.byteOffset + offset, HEADER_BYTES);
      const length = view.getUint32(5, true);
      if (length > MAX_PAYLOAD_BYTES) {
        failed = true;
        onInvalid(`a ${length}-byte frame is over hc's ${MAX_PAYLOAD_BYTES}-byte limit`);
        return;
      }
      if (buffer.length - offset < HEADER_BYTES + length) break;
      const payload = Uint8Array.prototype.slice.call(buffer, offset + HEADER_BYTES, offset + HEADER_BYTES + length);
      onFrame({ channel: view.getUint32(0, true), kind: buffer[offset + 4]!, payload });
      offset += HEADER_BYTES + length;
    }
    // the pipe or socket may reuse its buffer: keep a copy of the partial tail
    pending = Uint8Array.prototype.slice.call(buffer, offset);
  };
}

export interface ChannelHandlers {
  onData: (payload: Uint8Array) => void;
  /** the stream is over: hc's JSON reason when it sent one, or this side's when the line went */
  onClose: (reason: Record<string, unknown> | null) => void;
  credit?: "auto" | "manual";
}

export interface Channel {
  readonly id: number;
  /**
   * Whether hc takes FRAME_AUTOMATIC_INPUT on this stream: its hello named the feature and its
   * attach answer confirmed it, as hc's protocol requires before a client may send the kind.
   */
  readonly automaticInput: boolean;
  write: (payload: Uint8Array | string) => void;
  /** Reply bytes the viewer's terminal made itself: FRAME_AUTOMATIC_INPUT where confirmed, else plain DATA as before. */
  writeAutomatic: (payload: Uint8Array | string) => void;
  /** the viewer's grid; hc takes it as the terminal's size, this being the last active viewer */
  resize: (cols: number, rows: number) => void;
  credit: (bytes: number) => void;
  /** the viewer gained or lost focus: gaining it makes this viewer the active one */
  focus: (focused: boolean) => void;
  /** what the viewer's own terminal looks like (hc's `Display`: `fg`, `bg`, `cursor` as `#rrggbb`, `cell` in pixels) */
  facts: (display: Record<string, unknown>) => void;
  /**
   * Detaches; settles once hc answered with its own CLOSE (what was written before has gone in), the
   * line ended, or `DEFAULT_TIMEOUT_MS` passed with no answer, which says nothing of hc's side.
   */
  close: () => Promise<void>;
}

interface PendingCall {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  channel?: ChannelHandlers;
  /** the request went out: an end without its answer leaves its outcome unknown */
  sent: boolean;
}

interface OpenChannel {
  handlers: ChannelHandlers;
  /** this side sent CLOSE: hc's answering CLOSE settles it, and the stream's last bytes go unheard */
  closing?: () => void;
}

export interface HcTransport {
  readable: ReadableStream<Uint8Array>;
  write: (bytes: Uint8Array) => void;
  exited: Promise<unknown>;
  kill: () => void;
  /** why the transport ended, when it knows better than "closed" (a socket nobody listens on: `no_core`) */
  failure?: () => HcError | undefined;
}

interface Line {
  transport: HcTransport;
  hello: Promise<HelloInfo>;
  pending: Map<number, PendingCall>;
  channels: Map<number, OpenChannel>;
  /** frames on a channel whose call has not been answered yet: hc may send a stream's first frames before its reply */
  early: Map<number, Frame[]>;
  abandoned: Set<number>;
  heardAt: number;
  dead: boolean;
}

/** What the core answered hello with: what it can do is read from `methods` and `features`, never from `version`. */
export interface HelloInfo { version: string; core: { id: string; name: string }; methods: string[]; features: string[]; keeps_running_after_logout?: boolean | null }

/** What an HcConnection may be told beyond its transport; without them it keeps its defaults. */
export interface HcConnectionOptions {
  /** how long hello and each call wait for hc (default 10 s); a method with its own rule (methodTimeoutMs) and a call's own `timeoutMs` still win */
  timeoutMs?: number;
  /** hc's `machine_timeout` (config.toml, default 30 s): added to the waits that may cross to another machine */
  machineTimeoutMs?: number;
  /** hc's `wait_timeout` (config.toml, default 180 s): a wait's check-in when the call names none */
  waitTimeoutS?: number;
  /**
   * told once per line, first, when the line ends: the kind it ended for (`closed`, `timeout`,
   * `bad_frame`, `bad_hello`, `no_core`), before its waiting calls are failed and its channels hear `connection_lost`
   */
  onEnd?: (kind: string, message: string) => void;
  /**
   * told when a channel handler (`onData`, `onClose`) throws: the line goes on, as every other consumer's calls and
   * channels ride it. Without it the error is rethrown from a microtask, so it still surfaces and is not swallowed.
   */
  onHandlerError?: (error: unknown) => void;
}

/** What one call may be told: its own timeout, and a signal that cancels it (`$/cancelRequest` once it was sent). */
export interface CallOptions { timeoutMs?: number; signal?: AbortSignal }

const seconds = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);

/**
 * How long a call waits for its answer, per method (herdr-core's own waits, S2 §15.2): a wait, or a
 * send or run with `wait`, checks in after its `timeout` (else hc's `wait_timeout`); a send without
 * wait may sit out a person's draft (`draft_wait`, 60 s); a template run waits up to 60 s for the
 * program to be ready; machine.exec and interrupt run for their own `timeout`. Everything else: `base`.
 */
export function methodTimeoutMs(method: string, params: Record<string, unknown> | undefined, base = DEFAULT_TIMEOUT_MS, options: { machineTimeoutMs?: number; waitTimeoutS?: number } = {}): number {
  const machine = options.machineTimeoutMs ?? 30_000;
  const waits = () => (seconds(params?.["timeout"]) ?? options.waitTimeoutS ?? 180) * 1000 + machine + 5_000;
  switch (method) {
    case "terminal.wait":
      return waits();
    case "terminal.send":
    case "terminal.run":
      return params?.["wait"] === true ? waits() : Math.max(base, 70_000);
    case "machine.exec":
      return (seconds(params?.["timeout"]) ?? 60) * 1000 + machine + 5_000;
    case "terminal.interrupt":
      return (seconds(params?.["timeout"]) ?? 10) * 1000 + 5_000;
    case "terminal.keys":
      return Math.max(base, 20_000);
    case "terminal.put":
    case "file.read":
    case "file.write":
    case "file.edit":
      return Math.max(base, 60_000);
    case "server.stop":
    case "server.restart":
      return Math.max(base, 30_000);
    default:
      return base;
  }
}

export class HcConnection {
  private line: Line | null = null;
  private nextId = 1;
  private readonly spawn: () => HcTransport;
  private readonly timeoutMs: number;
  private readonly helloTimeoutMs: number;
  private readonly machineTimeoutMs: number | undefined;
  private readonly waitTimeoutS: number | undefined;
  private readonly onEnd: ((kind: string, message: string) => void) | undefined;
  private readonly onHandlerError: (error: unknown) => void;

  constructor(spawn: () => HcTransport, options: HcConnectionOptions = {}) {
    this.spawn = spawn;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.helloTimeoutMs = options.timeoutMs ?? HELLO_TIMEOUT_MS;
    this.machineTimeoutMs = options.machineTimeoutMs;
    this.waitTimeoutS = options.waitTimeoutS;
    this.onEnd = options.onEnd;
    this.onHandlerError = options.onHandlerError ?? ((error) => queueMicrotask(() => { throw error }));
  }

  async hello(): Promise<HelloInfo> {
    return this.current().hello;
  }

  /** Whether a line is up now (it may still end before the next call). */
  get connected(): boolean {
    return this.line !== null && !this.line.dead;
  }

  call<M extends HcMethod>(method: M, params?: HcMethods[M]["params"], options?: number | CallOptions): Promise<HcMethods[M]["result"]> {
    const given = typeof options === "number" ? { timeoutMs: options } : options ?? {};
    const record = { ...(params ?? {}) } as Record<string, unknown>;
    const timeoutMs = given.timeoutMs ?? methodTimeoutMs(method, record, this.timeoutMs, this.waitOptions());
    return this.request<HcMethods[M]["result"]>(method, record, timeoutMs, undefined, undefined, given.signal);
  }

  async open<M extends HcStreamMethod>(method: M, params: HcMethods[M]["params"], handlers: ChannelHandlers, timeoutMs = this.timeoutMs): Promise<{ result: HcMethods[M]["result"]; channel: Channel }> {
    const line = this.current();
    const result = await this.request<HcMethods[M]["result"]>(method, { ...params }, timeoutMs, handlers, line);
    // framed mode always answers with a channel (only plain mode's subscribe has none)
    const id = result.channel as number;
    const live = () => !line.dead && line.channels.get(id)?.closing === undefined;
    const features = (await line.hello).features;
    const automaticInput = features.includes(AUTOMATIC_INPUT_FEATURE) && (result as { automatic_input?: unknown }).automatic_input === true;
    // an event channel stalls at hc's 256 KiB window and then misses events: give it room up front
    if (method === "events.subscribe" && handlers.credit !== "manual" && live()) line.transport.write(encodeFrame(id, FRAME_CREDIT, credit(EVENT_BONUS_CREDIT)));
    return {
      result,
      channel: {
        id,
        automaticInput,
        write: (payload) => {
          if (live()) line.transport.write(encodeFrame(id, FRAME_DATA, payload));
        },
        writeAutomatic: (payload) => {
          if (live()) line.transport.write(encodeFrame(id, automaticInput ? FRAME_AUTOMATIC_INPUT : FRAME_DATA, payload));
        },
        resize: (cols, rows) => {
          if (!live()) return;
          const grid = new Uint8Array(4);
          const view = new DataView(grid.buffer);
          view.setUint16(0, cols, true);
          view.setUint16(2, rows, true);
          line.transport.write(encodeFrame(id, FRAME_RESIZE, grid));
        },
        credit: (bytes) => {
          if (bytes > 0 && live()) line.transport.write(encodeFrame(id, FRAME_CREDIT, credit(bytes)));
        },
        focus: (focused) => {
          if (live()) line.transport.write(encodeFrame(id, FRAME_FOCUS, new Uint8Array([focused ? 1 : 0])));
        },
        facts: (display) => {
          if (live()) line.transport.write(encodeFrame(id, FRAME_FACTS, JSON.stringify(display)));
        },
        close: () => {
          const open = line.channels.get(id);
          if (line.dead || !open) return Promise.resolve();
          if (open.closing) {
            const { promise, resolve } = Promise.withResolvers<void>();
            const before = open.closing;
            open.closing = () => { before(); resolve(); };
            return promise;
          }
          const { promise, resolve } = Promise.withResolvers<void>();
          // a CLOSE hc never answers still lets the caller go: the channel is forgotten, as if answered
          const timer = setTimeout(() => {
            if (line.channels.get(id) !== open) return;
            line.channels.delete(id);
            line.abandoned.add(id);
            open.closing?.();
          }, DEFAULT_TIMEOUT_MS);
          open.closing = () => { clearTimeout(timer); resolve(); };
          line.transport.write(encodeFrame(id, FRAME_CLOSE, new Uint8Array(0)));
          return promise;
        },
      },
    };
  }

  close(): void {
    const line = this.line;
    this.line = null;
    if (line) this.end(line, "closed", "the hc connection was closed");
  }

  private waitOptions(): { machineTimeoutMs?: number; waitTimeoutS?: number } {
    return { ...(this.machineTimeoutMs !== undefined ? { machineTimeoutMs: this.machineTimeoutMs } : {}), ...(this.waitTimeoutS !== undefined ? { waitTimeoutS: this.waitTimeoutS } : {}) };
  }

  private async request<T>(method: string, params: Record<string, unknown>, timeoutMs: number, channel?: ChannelHandlers, given?: Line, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new HcError("aborted", `hc ${method} was aborted before it was sent`);
    const line = given ?? this.current();
    const id = this.nextId++;
    let sentAt = Number.POSITIVE_INFINITY;
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    let waitingHello = true;
    const pending: PendingCall = { resolve: resolve as (result: unknown) => void, reject, timer: undefined as unknown as ReturnType<typeof setTimeout>, ...(channel ? { channel } : {}), sent: false };
    const onAbort = () => {
      if (line.pending.get(id) !== pending) return;
      line.pending.delete(id);
      clearTimeout(pending.timer);
      // hc stops a send's draft hold, an exec or a put it is running; the answer that may still come is dropped
      if (pending.sent && !line.dead) line.transport.write(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } })));
      reject(new HcError("aborted", `hc ${method} was aborted`, { uncertain: pending.sent }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    void promise.then(() => signal?.removeEventListener("abort", onAbort), () => signal?.removeEventListener("abort", onAbort));
    pending.timer = setTimeout(() => {
      if (waitingHello) {
        this.end(line, "timeout", `hc hello timed out after ${timeoutMs}ms`);
        return;
      }
      line.pending.delete(id);
      reject(new HcError("timeout", `hc ${method} timed out after ${timeoutMs}ms`, { uncertain: pending.sent }));
      // a slow answer (a send waiting for quiet) is no fault of the line; a line that said nothing since is wedged
      if (line.heardAt < sentAt) this.end(line, "timeout", "hc stopped answering");
    }, timeoutMs);
    line.pending.set(id, pending);
    void line.hello.then(() => {
      waitingHello = false;
      if (line.dead || line.pending.get(id) !== pending) return;
      sentAt = performance.now();
      pending.sent = true;
      line.transport.write(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", id, method, params })));
    }).catch((error: unknown) => {
      line.pending.delete(id);
      clearTimeout(pending.timer);
      reject(error);
    });
    return promise;
  }

  private current(): Line {
    if (this.line && !this.line.dead) return this.line;
    const transport = this.spawn();
    const { promise: hello, resolve: helloDone, reject: helloFailed } = Promise.withResolvers<HelloInfo>();
    // a hello nobody awaited yet must not surface as an unhandled rejection
    hello.catch(() => {});
    const line: Line = { transport, hello, pending: new Map(), channels: new Map(), early: new Map(), abandoned: new Set(), heardAt: performance.now(), dead: false };
    this.line = line;
    const fail = (kind: string, message: string) => {
      helloFailed(new HcError(kind, message));
      this.end(line, kind, message);
    };
    const ended = () => {
      const why = transport.failure?.();
      fail(why?.kind ?? "closed", why?.message ?? "the line to hc ended");
    };
    const helloTimer = setTimeout(() => fail("timeout", `hc did not answer hello within ${this.helloTimeoutMs}ms`), this.helloTimeoutMs);
    void hello.then(() => clearTimeout(helloTimer), () => clearTimeout(helloTimer));
    const readFrame = makeFrameReader((frame) => this.onFrame(line, frame), (reason) => this.end(line, "bad_frame", `hc sent an invalid frame (${reason})`));
    void (async () => {
      const reader = transport.readable.getReader();
      const decoder = new TextDecoder();
      let plain = "";
      let framed = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          line.heardAt = performance.now();
          if (framed) { readFrame(value); continue; }
          // the hello's answer is the one plain line; every byte after its newline is framed
          const end = value.indexOf(0x0a);
          plain += decoder.decode(end === -1 ? value : value.subarray(0, end), { stream: end === -1 });
          if (plain.length > MAX_PAYLOAD_BYTES) { fail("bad_hello", "hc's hello answer is over its size limit"); return; }
          if (end === -1) continue;
          framed = true;
          const info = parseHello(plain);
          if (typeof info === "string") { fail("bad_hello", info); return; }
          helloDone(info);
          if (end + 1 < value.length) readFrame(value.subarray(end + 1));
        }
      } catch {
      }
      ended();
    })();
    void transport.exited.then(ended, () => {});
    transport.write(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "hello", params: { generation: HC_GENERATION, framed: true } })}\n`));
    return line;
  }

  private onFrame(line: Line, frame: Frame): void {
    if (line.dead) return;
    if (frame.channel === 0) {
      if (frame.kind === FRAME_DATA) this.onMessage(line, frame.payload);
      return;
    }
    const open = line.channels.get(frame.channel);
    if (!open) {
      if (line.abandoned.has(frame.channel)) {
        if (frame.kind === FRAME_CLOSE) line.abandoned.delete(frame.channel);
        return;
      }
      // not ours yet: kept for the call whose answer names this channel (hc stops sending past its credit window)
      line.early.set(frame.channel, [...(line.early.get(frame.channel) ?? []), frame]);
      return;
    }
    if (frame.kind === FRAME_DATA) {
      // credit back what was taken: hc holds a stream at 256 KiB unacknowledged
      if (!open.closing) {
        if (open.handlers.credit !== "manual") line.transport.write(encodeFrame(frame.channel, FRAME_CREDIT, credit(frame.payload.length)));
        this.guard(() => open.handlers.onData(frame.payload));
      }
    } else if (frame.kind === FRAME_CLOSE) {
      line.channels.delete(frame.channel);
      open.closing?.();
      this.guard(() => open.handlers.onClose(parseReason(frame.payload)));
    }
  }

  /** a consumer's handler runs inside the frame reader, where a throw would end the line for every consumer */
  private guard(handler: () => void): void {
    try { handler(); } catch (error) { this.onHandlerError(error); }
  }

  private onMessage(line: Line, payload: Uint8Array): void {
    let message: unknown;
    try {
      message = JSON.parse(new TextDecoder().decode(payload));
    } catch {
      this.end(line, "bad_frame", "hc sent a message that is not JSON");
      return;
    }
    if (typeof message !== "object" || message === null || !("id" in message) || typeof message.id !== "number") return;
    const call = line.pending.get(message.id);
    const answered = "result" in message && typeof message.result === "object" && message.result !== null && "channel" in message.result ? message.result.channel : undefined;
    if (!call) {
      // a stream whose call gave up waiting: nobody reads it, so hc is told to end it
      if (typeof answered === "number") {
        line.early.delete(answered);
        line.abandoned.add(answered);
        line.transport.write(encodeFrame(answered, FRAME_CLOSE, new Uint8Array(0)));
      }
      return;
    }
    line.pending.delete(message.id);
    clearTimeout(call.timer);
    if ("error" in message && typeof message.error === "object" && message.error !== null) {
      const error = message.error;
      const data = "data" in error && typeof error.data === "object" && error.data !== null ? error.data : null;
      const kind = data && "kind" in data && typeof data.kind === "string" ? data.kind : "error";
      const hint = data && "hint" in data && typeof data.hint === "string" ? data.hint : undefined;
      const code = "code" in error && typeof error.code === "number" ? error.code : undefined;
      call.reject(new HcReplyError(kind, "message" in error && typeof error.message === "string" ? error.message : "hc refused the call", { ...(hint !== undefined ? { hint } : {}), ...(code !== undefined ? { code } : {}) }));
      return;
    }
    const result = "result" in message ? message.result : null;
    const channel = typeof result === "object" && result !== null && "channel" in result ? result.channel : undefined;
    if (call.channel && typeof channel === "number") {
      line.channels.set(channel, { handlers: call.channel });
      const early = line.early.get(channel) ?? [];
      line.early.delete(channel);
      for (const frame of early) this.onFrame(line, frame);
    }
    call.resolve(result);
  }

  private end(line: Line, kind: string, message: string): void {
    if (line.dead) return;
    line.dead = true;
    this.onEnd?.(kind, message);
    if (this.line === line) this.line = null;
    for (const call of line.pending.values()) {
      clearTimeout(call.timer);
      call.reject(new HcError(kind, message, { uncertain: call.sent }));
    }
    line.pending.clear();
    line.early.clear();
    line.abandoned.clear();
    const channels = [...line.channels.values()];
    line.channels.clear();
    for (const open of channels) {
      open.closing?.();
      this.guard(() => open.handlers.onClose({ reason: "connection_lost" }));
    }
    try { line.transport.kill(); } catch { }
  }
}

function credit(bytes: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, bytes, true);
  return payload;
}

function parseReason(payload: Uint8Array): Record<string, unknown> | null {
  if (payload.length === 0) return null;
  try {
    const reason: unknown = JSON.parse(new TextDecoder().decode(payload));
    return typeof reason === "object" && reason !== null && !Array.isArray(reason) ? reason as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function parseHello(text: string): HelloInfo | string {
  let message: { result?: { generation?: unknown; framed?: unknown; version?: unknown; core?: { id?: unknown; name?: unknown }; methods?: unknown; features?: unknown; keeps_running_after_logout?: unknown }; error?: { message?: unknown } };
  try {
    message = JSON.parse(text);
  } catch {
    return "hc answered hello with something that is not JSON";
  }
  if (message.error) return `hc refused hello: ${typeof message.error.message === "string" ? message.error.message : "no reason given"}`;
  const result = message.result;
  if (result?.generation !== HC_GENERATION) return `hc speaks protocol generation ${String(result?.generation)}; this client speaks ${HC_GENERATION}`;
  if (result.framed !== true) return "hc did not switch the connection to framed mode";
  if (typeof result.version !== "string" || typeof result.core?.id !== "string" || typeof result.core.name !== "string") return "hc's hello is missing its version or core";
  const strings = (list: unknown): string[] => (Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []);
  const lingers = result.keeps_running_after_logout;
  return { version: result.version, core: { id: result.core.id, name: result.core.name }, methods: strings(result.methods), features: strings(result.features), ...(typeof lingers === "boolean" || lingers === null ? { keeps_running_after_logout: lingers } : {}) };
}
