// Derived from devswha/ovis@741a7f1d (MIT), server/approvals/hub.ts
// Changed: a pane is a worker (hc terminal name); Linux and macOS only (no named pipe); a socket path over 100 bytes
// falls back to $XDG_RUNTIME_DIR/ff-approvals-<hash>/; the relay is this package's bin/approval-relay.mjs run by an
// absolute node; release() lets the service free held requests when hc reports the status leaving blocked; a held
// request also carries its tool, title and time for the chat card; the screen-binding helpers holds, showsOnly,
// answer and decision are dropped (the floor reads no screens), shown is kept.
/**
 * The approvals an agent the floor starts asks through its own hook, held open while a card shows them: one hub for
 * every agent, with a small adapter per agent (ApprovalAdapter) for what differs.
 *
 * The hub owns the channel and everything about a request once it arrives: the listener (a unix socket in a 0700
 * folder of the floor's state), a key per launch that names the worker the agent was started in, the held requests
 * and their ids, releasing them, and answering them. The hook runs bin/approval-relay.mjs, which seals its request
 * with the launch's key and takes only an answer sealed with it. A loopback port would not do: once the floor stopped,
 * another process could take the port and answer for it. The unix socket's path stays the same across restarts; a
 * request under a key a restarted hub does not know gets no decision.
 *
 * Whatever the hub cannot be sure of gets no decision, and the agent's own terminal dialog stands: an agent without an
 * adapter, a version its adapter does not support (or none read), an event its adapter does not take, a command a card
 * could not show whole, and any failure of the channel. The hub is additive: it never allows anything by itself.
 *
 * A held request is kept apart from any screen: `held` lists a worker's requests and `settle` answers one by its id.
 * Claude Code's dialog and the hook race, and the first answer wins (measured by Ovis on 2.1.330); a request answered
 * in the terminal stays open on the hook's side, so the hub releases it when hc reports the worker's status leaving
 * `blocked` (`release`), when Claude ends the hook (the connection closes), or after HELD_MS. An adapter may also read
 * the turns its agent's hook tells of (`onTurn`) and the commands it says the agent ran (`onCommand`), which ask
 * nothing and get no answer.
 *
 * Codex asks no hook: a client of its app server would hold its requests with `hold` and release them when Codex says
 * they were answered (plan P3 C15, not built tonight).
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isNonce, keyDigest, LINE_MAX, lineObject, seal, unseal } from "../bin/approval-relay.mjs";
import { settingsFile } from "./settings-file.ts";

export type ApprovalDecision = "allow" | "deny";

/** One approval an agent asks, as a card shows it. */
export interface ApprovalRequest {
  command: string;
  description: string | null;
  /** the agent's tool name (Claude's `tool_name`), for the card */
  tool?: string;
  /** what the agent's own dialog calls it ("Bash command", "Edit file"), for the card's heading */
  title?: string;
  /**
   * What the agent's dialog shows of this request, whole, to tell it from another: its command unless set (Claude's
   * file dialogs show the file's path, not the text the card shows).
   */
  subject?: string;
  /** which of the agent's dialogs shows it, where it has several (Codex's command, edit, grant): no other is its */
  dialog?: string;
}

/**
 * What a read of the screen found of the agent's approval dialog: the subject of the request it asks (its command),
 * whole, or null where the screen does not show it whole (a panel taller than the pane).
 */
export interface ApprovalDialog {
  command: string | null;
  /** which of the agent's dialogs it is, where it has several (ApprovalRequest.dialog) */
  kind?: string;
}

/** A turn of the agent's that its hook told began (its prompt) or ended, with the prompt's id where the agent gives one. */
export interface TurnEvent {
  turn: "began" | "ended";
  prompt: string | null;
}

/**
 * A command the agent's hook told it ran: one of its own (`builtin`), or a skill or custom command it expanded, with the
 * argument it was given where the hook names it.
 */
export interface CommandEvent {
  name: string;
  builtin: boolean;
  args?: string;
}

/** A permission mode an agent's hook told, with the session it told it in. */
export interface ToldMode {
  mode: string;
  session: string;
}

export interface HeldApproval {
  /** what a card built on this request carries in its id, so that its answer settles this request and no other */
  id: string;
  /** the adapter's agent kind */
  kind: string;
  command: string;
  description: string | null;
  tool: string;
  title: string;
  /** when the hub took the request, by its clock */
  at: number;
}

/** What an agent's adapter fills in. Every method may refuse (null): the request is then the terminal's. */
export interface ApprovalAdapter {
  /** the agent kind it serves, as the floor's harness id names it */
  readonly kind: string;
  /** whether this version of the agent takes the hook as launchArgs adds it; an unknown version gets none */
  supports(version: string): boolean;
  /**
   * The agent's arguments (after its program) with the hook added, which runs `hook.command` with `hook.args`. Files
   * it needs go in `dir`, the hub's own private folder. It never edits the user's own settings. Null leaves the launch
   * without the hook.
   */
  launchArgs(args: readonly string[] | undefined, hook: { command: string; args: string[] }, dir: string): string[] | null;
  /** The approval an event the hook sent asks, or null for one the hub gives no decision on. */
  toCard(event: unknown): ApprovalRequest | null;
  /** The turn an event the hook sent tells of, for an agent whose hook tells them (Claude's Stop), else null. */
  turn?(event: unknown): TurnEvent | null;
  /** The permission mode an event the hook sent was sent under, and the agent's session it was in, else null. */
  mode?(event: unknown): ToldMode | null;
  /** The command an event the hook sent says the agent ran (Claude's PostCompact), else null. */
  command?(event: unknown): CommandEvent | null;
  /** What the hook prints for a decision, or for none (null), after which the agent's own dialog stands. */
  toAnswer(decision: ApprovalDecision | null): string;
}

interface Launch {
  key: string;
  worker: string;
  adapter: ApprovalAdapter;
  /** The nonces of the sealed requests this launch took, oldest first: a request line sent again is refused (T7b). */
  taken: Set<string>;
}

/** Who asks a held request: the agent kind its card names. */
export type ApprovalSource = Pick<ApprovalAdapter, "kind">;

interface Pending extends ApprovalRequest {
  nonce: string;
  adapter: ApprovalSource;
  at: number;
  /** released only by whoever holds it (hold), never by a read of the screen or a status change */
  pinned: boolean;
  settle: (decision: ApprovalDecision | null) => void;
}

/** The most of an event the hub reads, in UTF-8 bytes. */
export const EVENT_MAX = 256 * 1024;
/** A read of the screen or a status change just before the agent draws its dialog must not release the hook it sent with it. */
export const GRACE_MS = 3_000;
/** Claude Code's own default for a command hook: past it the agent has stopped waiting on the request. */
export const HELD_MS = 600_000;
/** Under the shortest limit on a socket's path (104 bytes on macOS), with room for its terminating byte. */
export const SOCKET_PATH_MAX = 100;
export const LAUNCHES_MAX = 256;
/** The nonces one launch remembers; past it the oldest is forgotten (a hook is one request at a time, so this is far more than it sends). */
export const NONCES_MAX = 1024;
/** The most of a card's body the card shows. */
export const CARD_BODY_MAX = 12_000;
const SOCKET_NAME = "hub.sock";
const KEY_SUFFIX = ".key";

/** The relay this package ships: run by an absolute node, it needs no PATH and reads no project file. */
export const RELAY_PATH = fileURLToPath(new URL("../bin/approval-relay.mjs", import.meta.url));

const spaced = (text: string): string => text.trim().replace(/\s+/g, " ");
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a dialog whose panel shows `screen` as its command shows this command, whole. Runs of white space count as
 * one; a line break on the screen is where the pane wrapped, which takes the space it broke at, or breaks a word.
 */
function shows(screen: string, command: string): boolean {
  const lines = screen.split("\n").map(spaced).filter(Boolean);
  return lines.length > 0 && new RegExp(`^${lines.map(literal).join(" ?")}$`).test(spaced(command));
}

/**
 * Whether the card can show this text as it is: no control character but newline and tab, no format character (bidi
 * controls, zero-width ones) or separator that draws a line break, no lone surrogate, and no run of blank lines or of
 * spaces long enough to push the rest out of sight.
 */
export function showable(text: string): boolean {
  return !/(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) && !/(?:^|\n)(?:[^\S\n]*\n){3}/.test(text) && !/[^\S\n]{40,}/.test(text);
}

/** In the order the agent's dialog draws them. */
export function heldBody(held: Pick<ApprovalRequest, "command" | "description">): string {
  return held.description === null ? held.command : `${held.description}\n${held.command}`;
}

/** Computed from the command and words again at each answer: the card's answer settles a request only while it holds what the card showed. */
const idOf = (entry: Pending): string =>
  createHash("sha256").update(JSON.stringify([entry.nonce, entry.command, entry.description])).digest("hex").slice(0, 16);

const publicOf = (entry: Pending): HeldApproval => ({
  id: idOf(entry), kind: entry.adapter.kind, command: entry.command, description: entry.description,
  tool: entry.tool ?? entry.adapter.kind, title: entry.title ?? "Approval", at: entry.at,
});

const subjectOf = (entry: Pending): string => entry.subject ?? entry.command;

/**
 * Where the hub listens: `hub.sock` in its folder, or, when that path is longer than a socket's path may be, in a
 * folder of its own under the runtime folder named by the hub folder's digest. Null when neither fits.
 */
export function hubAddress(dir: string, runtimeDir: string | null | undefined): string | null {
  const own = join(resolve(dir), SOCKET_NAME);
  if (Buffer.byteLength(own) <= SOCKET_PATH_MAX) return own;
  if (!runtimeDir) return null;
  const digest = createHash("sha256").update(resolve(dir)).digest("hex").slice(0, 16);
  const fallback = join(resolve(runtimeDir), `ff-approvals-${digest}`, SOCKET_NAME);
  return Buffer.byteLength(fallback) <= SOCKET_PATH_MAX ? fallback : null;
}

/** What the hook runs, before its own arguments: an absolute node and the absolute relay script, no shell. */
export function relayCommand(execPath: string = process.execPath, relayPath: string = RELAY_PATH): string[] {
  return [execPath, relayPath];
}

/** A 0700 folder of this account's own, made if missing and narrowed if not, never through a link. */
function privateFolder(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const folder = lstatSync(dir);
  const uid = process.getuid?.();
  if (!folder.isDirectory() || (uid !== undefined && folder.uid !== uid)) throw new Error(`${dir} is not a folder of this account`);
  chmodSync(dir, 0o700);
}

export interface ApprovalHubOptions {
  now?: () => number;
  heldMs?: number;
  /** how long after a request arrives a status change may release it (release), GRACE_MS unless set */
  graceMs?: number;
  onHeld?: (worker: string) => void;
  onSettled?: (worker: string) => void;
  /** a turn of the agent started in `worker` began or ended, as its hook told */
  onTurn?: (worker: string, kind: string, turn: TurnEvent) => void;
  /** the agent started in `worker` ran a command, as its hook told */
  onCommand?: (worker: string, kind: string, command: CommandEvent) => void;
  /** what the hook runs, before its own arguments (relayCommand unless set) */
  relay?: readonly string[];
  /** where a socket whose path in `dir` is too long goes ($XDG_RUNTIME_DIR unless set; null: nowhere) */
  runtimeDir?: string | null;
  /** where the hub says what went wrong (console.error unless set) */
  log?: (line: string) => void;
}

export class ApprovalHub {
  private listener: Server | null = null;
  /** stopped with the service: a launch prepared after that gets no hook, and opens no listener again */
  private stopped = false;
  private readonly launches = new Map<string, Launch>();
  private readonly pending = new Map<string, Pending[]>();
  /** each worker's agent's permission mode, as its hook last told */
  private readonly modes = new Map<string, ToldMode>();
  private readonly adapters: ReadonlyMap<string, ApprovalAdapter>;
  readonly dir: string;
  /** the socket the relays connect to, or null when no path fits (then no launch gets the hook) */
  readonly address: string | null;

  constructor(dir: string, adapters: readonly ApprovalAdapter[], private readonly options: ApprovalHubOptions = {}) {
    this.dir = resolve(dir);
    this.adapters = new Map(adapters.map((adapter) => [adapter.kind, adapter]));
    this.address = hubAddress(this.dir, options.runtimeDir === undefined ? process.env["XDG_RUNTIME_DIR"] : options.runtimeDir);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private log(line: string): void {
    (this.options.log ?? console.error)(`approval hub: ${line}`);
  }

  /** The permission mode the hook of the agent started in `worker` last told, and in which of its sessions, or null. */
  toldMode(worker: string): ToldMode | null {
    return this.modes.get(worker) ?? null;
  }

  /** Whether an agent of this kind asks its approvals through the hub. */
  handles(kind: string): boolean {
    return this.adapters.has(kind);
  }

  private listen(address: string): void {
    if (this.listener !== null) return;
    privateFolder(this.dir);
    // a settings file or key file is of an earlier run of this hub, which nothing here answers any more, and the
    // socket of that run is in the way of this one's
    for (const name of readdirSync(this.dir)) if (/\.(?:json|key|tmp)$/.test(name) || name === SOCKET_NAME) rmSync(join(this.dir, name), { force: true });
    const socketDir = resolve(address, "..");
    if (socketDir !== this.dir) {
      privateFolder(socketDir);
      rmSync(address, { force: true });
    }
    const listener = createServer((socket) => this.receive(socket));
    // a bind that fails comes as an event on the next tick: no hook works then, as its relay finds no answer, and the
    // service goes on
    listener.on("error", (error) => this.log(error.message));
    // the socket gets the umask's mode, and node:net binds it before listen returns
    const umask = process.umask(0o077);
    try {
      listener.listen(address);
      chmodSync(address, 0o600);
    } catch (error) {
      listener.close();
      throw error;
    } finally {
      process.umask(umask);
    }
    this.listener = listener;
  }

  /**
   * `args` (the agent's arguments after its program) for an agent of `kind`, at `version`, started in `worker`, with
   * its hook. Whatever ran in the worker before is forgotten. An agent with no adapter, a version it does not support
   * or none, a hub that cannot listen, and an adapter that cannot add the hook leave `args` as they are.
   */
  launchArgs(kind: string, worker: string, args: readonly string[] | undefined, version: string | null): string[] | undefined {
    this.forget(worker);
    const unchanged = args === undefined ? undefined : [...args];
    const adapter = this.adapters.get(kind);
    if (this.stopped || adapter === undefined || version === null || !adapter.supports(version)) return unchanged;
    const address = this.address;
    if (address === null) {
      this.log(`no socket path of at most ${SOCKET_PATH_MAX} bytes for ${this.dir}`);
      return unchanged;
    }
    try {
      this.listen(address);
    } catch (error) {
      this.log(error instanceof Error ? error.message : String(error));
      return unchanged;
    }
    const key = randomBytes(32).toString("base64url");
    const [command, ...relay] = this.options.relay ?? relayCommand();
    let hooked: string[] | null;
    try {
      // the key goes in a file of its own (named by its digest), never on the agent's command line, which Claude Code
      // writes into its transcript (bin/approval-relay.mjs)
      const keyFile = settingsFile(key, this.dir, KEY_SUFFIX);
      hooked = adapter.launchArgs(args, { command: command!, args: [...relay, "--socket", address, "--launch-file", keyFile] }, this.dir);
    } catch (error) {
      this.log(`(${kind}) ${error instanceof Error ? error.message : String(error)}`);
      this.dropKey(keyDigest(key));
      return unchanged;
    }
    if (hooked === null) {
      this.dropKey(keyDigest(key));
      return unchanged;
    }
    this.launches.set(keyDigest(key), { key, worker, adapter, taken: new Set() });
    if (this.launches.size > LAUNCHES_MAX) this.dropLaunch(this.launches.keys().next().value!);
    return hooked;
  }

  private receive(socket: Socket): void {
    let received = "";
    let read = false;
    socket.setEncoding("utf8");
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk: string) => {
      if (read) return;
      received += chunk;
      if (received.length > LINE_MAX) return void socket.destroy();
      const end = received.indexOf("\n");
      if (end < 0) return;
      read = true;
      this.request(socket, received.slice(0, end));
    });
  }

  /** One request: refused (the connection closed, no answer) unless sealed with a known launch's key. */
  private request(socket: Socket, line: string): void {
    const envelope = lineObject(line);
    const nonce = envelope?.["nonce"];
    const launch = typeof envelope?.["launch"] === "string" ? this.launches.get(envelope["launch"]) : undefined;
    if (launch === undefined || !isNonce(nonce)) return void socket.destroy();
    const event = unseal(launch.key, "request", nonce, envelope!["sealed"]);
    if (event === null || Buffer.byteLength(event) > EVENT_MAX) return void socket.destroy();
    // sealed and genuine, but a line already taken is a replay of it: no second card for the same request
    if (launch.taken.has(nonce)) return void socket.destroy();
    launch.taken.add(nonce);
    if (launch.taken.size > NONCES_MAX) launch.taken.delete(launch.taken.values().next().value!);
    const reply = (decision: ApprovalDecision | null) => {
      if (socket.destroyed) return;
      socket.end(`${JSON.stringify({ sealed: seal(launch.key, "answer", nonce, launch.adapter.toAnswer(decision)) })}\n`);
    };
    let parsed: unknown;
    try { parsed = JSON.parse(event); } catch { return void socket.destroy(); }
    const mode = launch.adapter.mode?.(parsed) ?? null;
    if (mode !== null) this.modes.set(launch.worker, mode);
    // told, not asked: the hook prints nothing, so the agent goes on as it would without it
    const turn = launch.adapter.turn?.(parsed) ?? null;
    const command = turn === null ? launch.adapter.command?.(parsed) ?? null : null;
    if (turn !== null || command !== null) {
      socket.end(`${JSON.stringify({ sealed: seal(launch.key, "answer", nonce, "") })}\n`);
      if (turn !== null) this.options.onTurn?.(launch.worker, launch.adapter.kind, turn);
      else this.options.onCommand?.(launch.worker, launch.adapter.kind, command!);
      return;
    }
    const card = launch.adapter.toCard(parsed);
    // an event the adapter does not take, or a command the card could not show whole or as it is, is the terminal's: a
    // Yes allows only what the card showed
    let timer: ReturnType<typeof setTimeout> | undefined;
    const entry = card === null ? null : this.add(launch.worker, card, launch.adapter, false, (decision) => { clearTimeout(timer); reply(decision); });
    if (entry === null) return reply(null);
    timer = setTimeout(() => entry.settle(null), this.options.heldMs ?? HELD_MS);
    timer.unref?.();
    // the agent ended its hook (answered in the terminal, or timed out)
    socket.on("close", () => entry.settle(null));
  }

  /** A held request of `worker`, or null for a card that could not show it whole or as it is. */
  private add(worker: string, card: ApprovalRequest, adapter: ApprovalSource, pinned: boolean, reply: (decision: ApprovalDecision | null) => void): Pending | null {
    const body = heldBody(card);
    if (body.length > CARD_BODY_MAX || !showable(body)) return null;
    let done = false;
    const entry: Pending = {
      ...card, adapter, pinned, nonce: randomBytes(16).toString("hex"), at: this.now(),
      settle: (decision) => {
        if (done) return;
        done = true;
        const left = (this.pending.get(worker) ?? []).filter((other) => other !== entry);
        if (left.length) this.pending.set(worker, left);
        else this.pending.delete(worker);
        reply(decision);
        this.options.onSettled?.(worker);
      },
    };
    this.pending.set(worker, [...this.pending.get(worker) ?? [], entry]);
    this.options.onHeld?.(worker);
    return entry;
  }

  /**
   * Holds a request an agent asks the floor directly, rather than through a hook (a Codex app-server client): its
   * card's allow or deny goes to `answer`, and so does no decision (null) when the worker is forgotten or the hub
   * stops. Neither the screen nor a status change releases it: the returned function does, once the agent says the
   * request was answered elsewhere. Null when the card could not show it whole or as it is: the agent's own dialog is
   * then the only way to answer it.
   */
  hold(worker: string, source: ApprovalSource, card: ApprovalRequest, answer: (decision: ApprovalDecision | null) => void): (() => void) | null {
    if (this.stopped) return null;
    let released = false;
    const entry = this.add(worker, card, source, true, (decision) => { if (!released) answer(decision); });
    return entry === null ? null : () => { released = true; entry.settle(null); };
  }

  /** The requests `worker` holds, oldest first. */
  held(worker: string): HeldApproval[] {
    return (this.pending.get(worker) ?? []).map(publicOf);
  }

  /** Settles the request of `worker` whose id is `id` (null: no decision). False when no such request is held. */
  settle(worker: string, id: string, decision: ApprovalDecision | null): boolean {
    const entry = (this.pending.get(worker) ?? []).find((candidate) => idOf(candidate) === id);
    entry?.settle(decision);
    return entry !== undefined;
  }

  /**
   * Releases, with no decision, the requests `worker` holds from its hook that arrived at least `graceMs` ago: what the
   * service calls when hc reports the worker's status leaving `blocked` (the dialog was answered in the terminal, or
   * the agent moved on). A request that arrived more recently stays: its dialog may not have been drawn when the status
   * changed. Requests held through `hold` are released only by their holder. Returns how many were released.
   * That hc's status leaves `blocked` once Claude's dialog is answered is an inference (plan P3 C5); C12 measures it.
   */
  release(worker: string, reason: string, opts: { graceMs?: number } = {}): number {
    const grace = opts.graceMs ?? this.options.graceMs ?? GRACE_MS;
    const due = (this.pending.get(worker) ?? []).filter((entry) => !entry.pinned && this.now() - entry.at >= grace);
    for (const entry of due) entry.settle(null);
    if (due.length > 0 && reason !== "") this.log(`released ${due.length} held request(s) of ${worker}: ${reason}`);
    return due.length;
  }

  /**
   * The held requests a dialog on the screen leaves open, oldest first: those of its kind, but those showing another
   * command whole. A dialog that does not show its command whole leaves a request an agent asked directly (hold) open
   * only when it is the one of its kind held: of two, the screen cannot tell which it shows.
   */
  private open(worker: string, dialog: ApprovalDialog | null): Pending[] {
    if (dialog === null) return [];
    const { command, kind } = dialog;
    const open = (this.pending.get(worker) ?? []).filter((entry) => entry.dialog === kind && (command === null || shows(command, subjectOf(entry))));
    return command === null && open.length > 1 && open.some((entry) => entry.pinned) ? [] : open;
  }

  /**
   * What a read of `worker`'s screen found: the approval dialog on it, or null for none. A held request it leaves no
   * longer open (answered in the terminal) is released. The latest open request is returned, for its card to show
   * whole. The floor reads no screens tonight; this stays for a screen-aware caller.
   */
  shown(worker: string, dialog: ApprovalDialog | null): HeldApproval | null {
    const open = this.open(worker, dialog);
    for (const entry of this.pending.get(worker) ?? []) {
      if (!entry.pinned && !open.includes(entry) && this.now() - entry.at >= GRACE_MS) entry.settle(null);
    }
    return open.length ? publicOf(open.at(-1)!) : null;
  }

  /**
   * Forgets `worker`: what an agent started there asks is no longer this worker's (the terminal ended or closed, or
   * another agent starts in it). Its held requests are released with no decision, and its launches' requests get none.
   */
  forget(worker: string): void {
    this.modes.delete(worker);
    for (const entry of [...(this.pending.get(worker) ?? [])]) entry.settle(null);
    for (const [digest, launch] of this.launches) if (launch.worker === worker) this.dropLaunch(digest);
  }

  /** A launch no request is taken for any more, and its key file, so its hook finds no key and gives no decision. */
  private dropLaunch(digest: string): void {
    this.launches.delete(digest);
    this.dropKey(digest);
  }

  private dropKey(digest: string): void {
    rmSync(join(this.dir, `${digest}${KEY_SUFFIX}`), { force: true });
  }

  stop(): void {
    this.stopped = true;
    // each held request gets its answer (no decision, so the terminal's dialog stands) before the listener closes
    for (const list of [...this.pending.values()]) for (const entry of [...list]) entry.settle(null);
    if (this.listener === null) return;
    this.listener.close();
    this.listener = null;
    // a relay that finds no socket gives no decision at once, rather than waiting on one nothing answers
    if (this.address !== null) rmSync(this.address, { force: true });
  }
}
