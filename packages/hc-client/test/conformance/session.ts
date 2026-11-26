// Derived from herdrdev/herdr-core@v0.1.22 (Apache-2.0), crates/herdr-core/tests/common/mod.rs
// Changed: TypeScript for vitest; the core is startTestCore's (./testing) inside runtime-test, API calls go through HcConnection with one caller, the CLI only where a test asserts what the CLI prints; fake_ssh, executable, write_new_build and the watchdog left out (vitest's timeouts and the sandbox replace the watchdog).
/**
 * The upstream behaviour tests' Session, for the floor: one herdr-core of the test's own per test
 * (startTestCore, refused outside ~/.local/bin/runtime-test), driven through the floor's own client
 * (`api`, a framed HcConnection), a raw plain-mode line (`plain`), or the hc CLI in that core's
 * environment alone (`json`, `err`). After every test the core is stopped and, as upstream's Drop
 * does, any process still carrying the core's state folder in its environment is a leak that fails it.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
import { afterEach, expect } from 'vitest'
import type { HcConnection } from '../../src/connection.ts'
import type { SendResult, Terminal, TerminalRunParams, TerminalSendParams, TerminalWaitParams, WaitResult } from '../../src/hc-api.generated.ts'
import { hcCommand, pidAlive, type StartedTestCore, startTestCore, type StopReport } from '../../src/testing.ts'

/** Parsed JSON as the tests read it: any field, checked by the assertions. */
export type Json = any

/** A program that prints every byte it receives as hex, one at a time (plain od waits for 16 bytes). */
export const BYTES = 'stty raw -echo; while :; do dd bs=1 count=1 2>/dev/null | od -An -tx1; done'

/** The one caller of every API call here, so a wait follows the sends of the same test (S2 §8). */
export const CALLER = 'floor:conformance'

const WAIT_MS = 10_000

export const sleep = (ms: number) => new Promise<void>((wake) => setTimeout(wake, ms))

/** Until `ok()` holds, polling every 20 ms; fails after `ms` (upstream's wait_until, 10 s). */
export async function waitUntil(what: string, ok: () => boolean | Promise<boolean>, ms = WAIT_MS): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(20)
  }
}

/** A raw plain-mode connection: one JSON-RPC message per line, read in order. */
export interface Plain {
  socket: Socket
  /** writes one request and reads the next line, which in plain mode is its reply */
  call(id: number, method: string, params?: unknown): Promise<Json>
  /** writes a raw line */
  write(line: string): void
  /** the next line, parsed */
  read(ms?: number): Promise<Json>
  /** reads messages until one matches */
  next(want: (message: Json) => boolean, ms?: number): Promise<Json>
  close(): void
}

export function plainConnection(path: string): Promise<Plain> {
  return new Promise((ready, fail) => {
    const socket = connect(path)
    const lines: string[] = []
    let buffer = ''
    let ended = false
    let wake: (() => void) | null = null
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffer += chunk
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        lines.push(buffer.slice(0, at))
        buffer = buffer.slice(at + 1)
      }
      wake?.()
    })
    socket.on('close', () => {
      ended = true
      wake?.()
    })
    socket.once('error', fail)
    const line = async (ms: number): Promise<string> => {
      const deadline = Date.now() + ms
      while (lines.length === 0) {
        if (ended) throw new Error('the plain connection ended')
        const left = deadline - Date.now()
        if (left <= 0) throw new Error(`no line within ${ms} ms`)
        await new Promise<void>((woken) => {
          const timer = setTimeout(woken, left)
          wake = () => {
            clearTimeout(timer)
            woken()
          }
        })
        wake = null
      }
      return lines.shift()!
    }
    const read = async (ms = WAIT_MS) => JSON.parse(await line(ms)) as Json
    socket.once('connect', () =>
      ready({
        socket,
        write: (text) => void socket.write(`${text}\n`),
        call: async (id, method, params = {}) => {
          socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
          return read()
        },
        read,
        next: async (want, ms = WAIT_MS) => {
          const deadline = Date.now() + ms
          for (;;) {
            const message = await read(Math.max(1, deadline - Date.now()))
            if (want(message)) return message
          }
        },
        close: () => void socket.destroy(),
      }),
    )
  })
}

export interface Session {
  core: StartedTestCore
  root: string
  /** the floor's own client: a framed connection straight to this core's socket */
  api: HcConnection
  /** the hc CLI in this core's environment alone; never throws */
  hc(args: string[], timeoutMs?: number): Promise<{ exit: number; out: string; err: string }>
  /** `hc --json <args>`, which must succeed; its JSON stdout */
  json(args: string[], timeoutMs?: number): Promise<Json>
  /** `hc <args>`, which must fail; its exit code and the JSON error it printed on stderr */
  err(args: string[]): Promise<{ code: number; error: Json }>
  /** terminal.run of `argv` (no parent), its address */
  run(argv: string[], params?: TerminalRunParams): Promise<string>
  /** a fake agent: `sh -c` of script(body) */
  agent(body: string, params?: TerminalRunParams): Promise<string>
  get(t: string): Promise<Terminal>
  /** the root status word, or null */
  state(t: string): Promise<string | null>
  /** its text, with up to 100 lines of history */
  text(t: string): Promise<string>
  send(t: string, text: string, params?: Partial<TerminalSendParams>): Promise<SendResult>
  wait(t: string, params?: Partial<TerminalWaitParams>): Promise<WaitResult>
  /** a shell script with `r <report>` to send OSC 7501 and `w <name>` to wait for a file */
  script(body: string): string
  /** creates the file a script's `w <name>` waits for */
  touch(name: string): void
  plain(): Promise<Plain>
  /** anything else to close before the core stops */
  closeLater(close: () => void): void
}

/** `r <report>` sends OSC 7501, `w <name>` waits for `<root>/<name>`. */
export const scriptIn = (root: string, body: string) =>
  `r(){ printf '\\033]7501;%s\\033\\\\' "$1"; }; w(){ while [ ! -e ${root}/$1 ]; do sleep 0.02; done; }; ${body}`

async function open(env: Record<string, string>): Promise<Session> {
  const core = await startTestCore({ env })
  const api = core.connect()
  const closers: (() => void)[] = [() => api.close()]
  const hc = (args: string[], timeoutMs?: number) => hcCommand(core.bin, args, core.env, timeoutMs)
  const s: Session & { closers: (() => void)[] } = {
    core,
    root: core.root,
    api,
    closers,
    hc,
    json: async (args, timeoutMs) => {
      const out = await hc(['--json', ...args], timeoutMs)
      if (out.exit !== 0) throw new Error(`hc ${args.join(' ')} failed (${out.exit}): ${out.err.trim()}`)
      return JSON.parse(out.out) as Json
    },
    err: async (args) => {
      const out = await hc(args)
      if (out.exit === 0) throw new Error(`hc ${args.join(' ')} unexpectedly succeeded`)
      return { code: out.exit, error: JSON.parse(out.err) as Json }
    },
    run: async (argv, params = {}) => (await api.call('terminal.run', { argv, no_parent: true, ...params })).address,
    agent: (body, params) => s.run(['sh', '-c', scriptIn(core.root, body)], params),
    get: (t) => api.call('terminal.get', { terminal: t, caller: CALLER }),
    state: async (t) => ((await s.get(t)).status as { state?: string } | null | undefined)?.state ?? null,
    text: async (t) => (await api.call('terminal.read', { terminal: t, lines: 100, caller: CALLER })).text,
    send: (t, text, params = {}) => api.call('terminal.send', { terminal: t, text, caller: CALLER, ...params }),
    wait: (t, params = {}) => api.call('terminal.wait', { terminal: t, caller: CALLER, ...params }),
    script: (body) => scriptIn(core.root, body),
    touch: (name) => writeFileSync(join(core.root, name), ''),
    plain: async () => {
      const conn = await plainConnection(core.socket)
      closers.push(conn.close)
      return conn
    },
    closeLater: (close) => void closers.push(close),
  }
  return s
}

/** Processes (other than this one) whose environment names `needle`; Linux only, as upstream's procs_with. */
function procsWith(needle: string): number[] {
  const found: number[] = []
  for (const entry of readdirSync('/proc')) {
    const pid = Number(entry)
    if (!Number.isInteger(pid) || pid === process.pid) continue
    try {
      if (readFileSync(`/proc/${pid}/environ`, 'latin1').includes(needle)) found.push(pid)
    } catch {
      // gone, or not ours to read
    }
  }
  return found
}

export interface Closed {
  report: StopReport
  /** processes of the session still running after the stop and a 2 s grace, each killed */
  leaks: string[]
}

async function close(s: Session & { closers?: (() => void)[] }): Promise<Closed> {
  for (const closer of s.closers ?? []) closer()
  const report = await s.core.stop()
  const ours = `XDG_STATE_HOME=${s.root}/state\0`
  // a process in the act of exiting is not a leak: give stragglers a moment
  const deadline = Date.now() + 2000
  while (procsWith(ours).length > 0 && Date.now() < deadline) await sleep(50)
  const leaks: string[] = []
  for (const pid of procsWith(ours)) {
    let cmdline = '?'
    try {
      cmdline = readFileSync(`/proc/${pid}/cmdline`, 'latin1').replaceAll('\0', ' ').trim()
    } catch {
      // it ended meanwhile
    }
    leaks.push(`pid ${pid} (${cmdline}) still running after server stop`)
    // only a process that carries this session's own state folder: a test's own leak
    if (pidAlive(pid)) process.kill(pid, 'SIGKILL')
  }
  return { report, leaks }
}

/**
 * The per-test session factory of one spec file: every session it opened is stopped after each
 * test, and a stop that killed, could not prove, or left anything, or a leaked process, fails it.
 */
export function sessions(): (env?: Record<string, string>) => Promise<Session> {
  const opened: Session[] = []
  afterEach(async () => {
    const closed: Closed[] = []
    for (const s of opened.splice(0)) closed.push(await close(s))
    for (const { report, leaks } of closed) {
      expect(report).toMatchObject({ killed: [], unproven: [], alive: [], socketGone: true, rootGone: true })
      expect(leaks).toEqual([])
    }
  })
  return async (env = {}) => {
    const s = await open(env)
    opened.push(s)
    return s
  }
}
