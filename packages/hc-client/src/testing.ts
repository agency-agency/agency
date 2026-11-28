// Derived from devswha/ovis@741a7f1d (MIT), scripts/test-hc.ts
// Changed: node:child_process instead of the Bun spawn; roots made by mkdtemp as /var/tmp/ff-hc-XXXXXX (a pid-and-counter name collided between concurrent runtime-test runs, whose PID namespaces repeat pids); assertPrivateRuntime (the runtime-test marker), startTestCore, testHcBin and a private config.toml added; signalChildGroup and the adopt path left out.
/**
 * The one helper for a test's own herdr-core: its environment (isolatedHcEnv), a fresh folder for it
 * (coreFolder), a core started and stopped there (startTestCore), or the stop of cores a test started
 * itself (corePids, stopTestCores). Every hc command here first refuses an environment that is not
 * isolated (isolationProblem), and startTestCore first refuses a process outside
 * `~/.local/bin/runtime-test` (assertPrivateRuntime): the user's live cores are never addressed.
 * A pid is killed only once it is proven to still be the core or holder recorded for the test's own
 * core (provenCore). hc is always run by the absolute path the test gave.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { HcConnection, type HcConnectionOptions } from './connection.ts'
import { coreSocket, SOCKET_PATH_MAX, userCore } from './endpoint.ts'
import { socketTransport } from './transport-socket.ts'

/** how long an hc command or a stopped core's processes may take to end */
const STOP_WAIT_MS = 10_000
/**
 * The fleet herdr-core (hc 0.1.22, Nix): the current user's per-user profile link, the binary every runtime spec runs
 * unless FLOOR_TEST_HC_BIN names another. Read when it is needed, so a process without a passwd entry can still import
 * this module and name its own binary.
 */
export function fleetHcBin(): string {
  return `/etc/profiles/per-user/${userInfo().username}/bin/herdr-core`
}

type Env = Record<string, string | undefined>

/**
 * Why this process is not inside `~/.local/bin/runtime-test`, or null when it is: there, bwrap is
 * pid 1 of a private PID namespace and `/run/user/<uid>` is an empty tmpfs (no user bus, no systemd
 * manager), so no socket of the live session exists to be reached.
 */
export function runtimeProblem(env: Env = process.env): string | null {
  const uid = process.getuid?.()
  if (uid === undefined) return 'no uid on this platform'
  let init = ''
  try {
    init = readFileSync('/proc/1/comm', 'utf8').trim()
  } catch {
    return 'cannot read /proc/1/comm'
  }
  if (init !== 'bwrap') return `pid 1 is '${init}', not bwrap: run under ~/.local/bin/runtime-test (./check-runtime)`
  if (existsSync(`/run/user/${uid}/bus`)) return `/run/user/${uid}/bus exists: this is the live runtime dir`
  if (existsSync(`/run/user/${uid}/systemd/private`)) return `/run/user/${uid}/systemd/private exists: a user manager is reachable`
  if (env['XDG_RUNTIME_DIR'] !== `/run/user/${uid}`) return `XDG_RUNTIME_DIR is ${env['XDG_RUNTIME_DIR'] ?? 'unset'}, not the private /run/user/${uid}`
  return null
}

/** Throws unless this process runs inside runtime-test (runtimeProblem). Every runtime spec calls it first. */
export function assertPrivateRuntime(env: Env = process.env): void {
  const problem = runtimeProblem(env)
  if (problem) throw new Error(`refusing to touch hc outside the private runtime: ${problem}`)
}

/**
 * The herdr-core a runtime spec runs: FLOOR_TEST_HC_BIN, else the fleet binary, resolved to its store
 * path. A hand install (`~/bin/hc*`, `~/.local/share/herdr-core/*`) is refused.
 */
export function testHcBin(env: Env = process.env): string {
  const given = env['FLOOR_TEST_HC_BIN'] || fleetHcBin()
  const real = realpathSync(given)
  const home = homedir()
  for (const forbidden of [join(home, 'bin'), join(home, '.local', 'share', 'herdr-core')]) {
    if (real === forbidden || real.startsWith(`${forbidden}${sep}`)) throw new Error(`${given} resolves to ${real}, a hand-installed hc: use the fleet binary`)
  }
  return real
}

/**
 * A herdr-core of a test's own: its session, state, config and runtime folders under `root`, and the
 * environment hc runs in holds nothing of this process's but PATH (no inherited HC_*, HOME or XDG_*),
 * so no hc call of the test can reach the user's own core.
 */
export function isolatedHcEnv(root: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    HOME: `${root}/home`,
    LANG: 'C.UTF-8',
    // short names: hc's socket path must stay within the OS's limit (107 bytes)
    HC_SESSION: `t${process.pid}`,
    XDG_STATE_HOME: `${root}/state`,
    XDG_CONFIG_HOME: `${root}/config`,
    XDG_RUNTIME_DIR: `${root}/run`,
    HC_SOCKET: `${root}/run/hc.sock`,
    ...extra,
  }
}

/**
 * Why hc in `env` could reach a core that is not the test's own, or null when it cannot: it names
 * no HC_SOCKET or HC_SESSION of its own, the session is `default`, or its socket is the one the
 * user's own core listens on (userCore). With `root` (the folder the caller made for this core),
 * the socket, HOME and XDG folders must also lie under it, and the socket path within the OS's limit.
 */
export function isolationProblem(env: Env, root?: string): string | null {
  const socket = env['HC_SOCKET']
  // resolved first: `${root}/../elsewhere` names the root but lies outside it
  const inside = (name: string) => {
    const path = env[name]
    if (root === undefined || path === undefined) return false
    const rel = relative(resolve(root), resolve(path))
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  }
  if (!socket || !env['HC_SESSION']) return 'it names no HC_SOCKET and HC_SESSION of its own (isolatedHcEnv sets both)'
  if (env['HC_SESSION'] === 'default' || env['HC_SESSION'] === 'kitty-hc') return `its HC_SESSION is ${env['HC_SESSION']}`
  if (userCore(env)) return `${socket} is the user's own core`
  if (root === undefined) return null
  if (!inside('HC_SOCKET')) return `HC_SOCKET ${socket} is outside ${root}`
  if (!['HOME', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR'].every(inside)) return `HOME or an XDG folder is outside ${root}`
  if (Buffer.byteLength(socket) > SOCKET_PATH_MAX) return `the socket path ${socket} is longer than ${SOCKET_PATH_MAX} bytes: use a shorter base`
  return null
}

function refuseUnlessIsolated(env: Env, root?: string): void {
  const problem = isolationProblem(env, root)
  if (problem) throw new Error(`not an isolated core, so no hc command runs there: ${problem}`)
}

export const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The fields of /proc/<pid>/stat from the third (state) on, or null when the process is gone or there is no /proc. */
function statFields(pid: number): string[] | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'latin1')
    // the second field, the name in parentheses, may hold spaces and parentheses itself
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  } catch {
    return null
  }
}

/** when `pid` started (field 22 of /proc/<pid>/stat, clock ticks after boot), or null */
const startTime = (pid: number): string | null => statFields(pid)?.[19] ?? null

/**
 * Every pid a status read of this helper named, with its start time read right then: a later process
 * that gets the same number has another start time. Where there is no /proc nothing is recorded.
 */
const recordedStarts = new Map<number, string>()

function record(pids: number[]): number[] {
  for (const pid of pids) {
    const start = startTime(pid)
    if (start !== null) recordedStarts.set(pid, start)
  }
  return pids
}

/**
 * Whether `pid` is still the process a status of the core at `socket` named: it lives, its start time
 * is the one recorded with it, and the environment it was started in (which a core and its holders
 * keep) names that core's own socket. Without /proc nothing is proven.
 */
function provenCore(pid: number, socket: string): boolean {
  const recorded = recordedStarts.get(pid)
  if (recorded === undefined || startTime(pid) !== recorded) return false
  let environ: string
  try {
    environ = readFileSync(`/proc/${pid}/environ`, 'latin1')
  } catch {
    return false
  }
  const env = Object.fromEntries(environ.split('\0').filter((entry) => entry.includes('=')).map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]))
  return coreSocket({ env }).path === socket
}

/** A test's own core: the environment it was started in, and the pids of its core and holder known so far. */
export interface TestCore {
  env: Record<string, string>
  pids: number[]
}

/** What stopTestCores did, per core in the order given, and what it found left. */
export interface StopResult {
  /** `hc server stop`'s exit code, or null when no core was there to stop (no recorded pid alive, no socket) */
  stopped: (number | null)[]
  /** pids alive after the stop and the wait, proven to be the core's (provenCore), then killed: a test asserts this is empty, so a leak fails it */
  killed: number[]
  /** pids alive after the stop and the wait that could not be proven to be the core's, so not killed: a leak as well */
  unproven: number[]
  /** sockets still there at the end */
  socketsLeft: string[]
}

/** One deadline covers the child and both streams. */
export function hcCommand(bin: string, args: string[], env: Record<string, string>, timeoutMs = STOP_WAIT_MS): Promise<{ exit: number; out: string; err: string }> {
  refuseUnlessIsolated(env)
  return new Promise((done) => {
    const child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    let timedOut = false
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk))
    const deadline = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(deadline)
      done({ exit: 127, out, err: `${err}${error.message}` })
    })
    child.on('close', (code) => {
      clearTimeout(deadline)
      done({ exit: timedOut ? 124 : code ?? 1, out, err })
    })
  })
}

/** the core's and its holders' pids in what `hc server status --json` printed */
function statusPids(out: string): number[] {
  const status = JSON.parse(out) as { pid: number; holder?: { pid: number } | null; holders?: { pid: number }[] }
  return [...new Set([status.pid, ...(status.holder ? [status.holder.pid] : []), ...(status.holders ?? []).map((holder) => holder.pid)])]
}

/**
 * The pids of the core `env` names and of its holders, as `hc server status --json` there answers,
 * each recorded with its start time. Right after a start the holder is still null: read them again
 * later. Ask only a core known to run, since status starts one when none does.
 */
export async function corePids(bin: string, env: Record<string, string>): Promise<number[]> {
  refuseUnlessIsolated(env)
  const result = await hcCommand(bin, ['server', 'status', '--json'], env)
  if (result.exit !== 0) throw new Error(`hc server status exited ${result.exit}: ${result.err.trim()}`)
  return record(statusPids(result.out))
}

/** a core that runs for sure: every pid recorded for it alive and its socket there (status anywhere else could start one) */
const surelyRuns = (core: TestCore) => core.pids.length > 0 && core.pids.every(pidAlive) && existsSync(core.env['HC_SOCKET']!)

/** until `done()` holds or `waitMs` passed: hc's core and holder are daemons, whose exit no event announces */
async function settle(done: () => boolean, waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs
  while (!done() && Date.now() < deadline) await new Promise((wake) => setTimeout(wake, 25))
}

/**
 * Stops a test's own cores in the order given, each in its own environment. Before each stop the
 * core's holder is read again while the core surely runs; `hc server stop` runs only when a recorded
 * pid lives or the socket is there; then the pids and the socket are waited for. Whatever of a core
 * outlives `waitMs` is killed by its recorded pid, but only once provenCore shows the pid is still
 * that core's; any other pid alive is named in `unproven` and left alone. Throws before any hc
 * command when an environment is not isolated.
 */
export async function stopTestCores(bin: string, cores: TestCore[], waitMs = STOP_WAIT_MS): Promise<StopResult> {
  for (const core of cores) refuseUnlessIsolated(core.env)
  const stopped: (number | null)[] = []
  const killed: number[] = []
  const unproven: number[] = []
  for (const core of cores) {
    const socket = core.env['HC_SOCKET']!
    // a status that fails keeps the pids recorded so far
    if (surelyRuns(core)) core.pids = [...new Set([...core.pids, ...(await corePids(bin, core.env).catch(() => []))])]
    if (!core.pids.some(pidAlive) && !existsSync(socket)) {
      stopped.push(null)
      continue
    }
    stopped.push((await hcCommand(bin, ['server', 'stop'], core.env)).exit)
    await settle(() => !core.pids.some(pidAlive) && !existsSync(socket), waitMs)
    const ended: number[] = []
    for (const pid of core.pids.filter(pidAlive)) {
      if (!provenCore(pid, socket)) {
        unproven.push(pid)
        continue
      }
      ended.push(pid)
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // it ended right after the proof: a leak all the same, as it outlived the wait
      }
    }
    killed.push(...ended)
    await settle(() => !ended.some(pidAlive), waitMs)
  }
  return { stopped, killed, unproven, socketsLeft: cores.map((core) => core.env['HC_SOCKET']!).filter((socket) => existsSync(socket)) }
}

/**
 * A fresh folder for one core, `<base>/ff-hc-XXXXXX` made by mkdtemp (short, so hc's socket paths fit), with
 * home, state, config and run under it, and the environment hc runs in there. The name is never chosen from the pid:
 * concurrent runtime-test runs share `/var/tmp` and each sees the same small pids. Throws before anything runs when the
 * environment is not isolated.
 */
export function coreFolder(base = '/var/tmp', extra: Record<string, string> = {}): { root: string; env: Record<string, string> } {
  const root = mkdtempSync(join(base, 'ff-hc-'))
  for (const sub of ['home', 'state', 'config', 'run']) mkdirSync(join(root, sub), { mode: 0o700 })
  const env = isolatedHcEnv(root, extra)
  const problem = isolationProblem(env, root)
  if (problem) {
    rmSync(root, { recursive: true, force: true })
    throw new Error(`not an isolated core: ${problem}`)
  }
  return { root, env }
}

/** The config.toml a test core runs with (S2 §2): notes on, a fixed headless size, a small history, a plain shell. */
export const TEST_CONFIG = ['shell = ["sh"]', 'notes = true', 'headless = "120x40"', 'history_mb = 8', 'wait_timeout = 60', ''].join('\n')

/** What a stop of a started test core found: whether anything had to be killed, and what is left. */
export interface StopReport {
  pids: number[]
  killed: number[]
  unproven: number[]
  alive: number[]
  socketGone: boolean
  rootGone: boolean
}

/** A clean stop: nothing killed, nothing unproven, nothing left. */
export const stoppedCleanly = (report: StopReport): boolean =>
  report.killed.length === 0 && report.unproven.length === 0 && report.alive.length === 0 && report.socketGone && report.rootGone

export interface StartedTestCore extends TestCore {
  bin: string
  root: string
  socket: string
  /** an hc command in this core's environment alone */
  hc(args: string[]): Promise<{ exit: number; out: string; err: string }>
  /** a framed connection straight to this core's socket (never `connect`, so nothing can start another core) */
  connect(options?: HcConnectionOptions): HcConnection
  /** stops the core once (every caller awaits the same stop); the folder goes only once no pid is left */
  stop(): Promise<StopReport>
}

export interface StartTestCoreOptions {
  /** herdr-core to run (default testHcBin()) */
  bin?: string
  base?: string
  /** extra environment for the core and every terminal it starts (default `HC_SETTLE_MS=0`) */
  env?: Record<string, string>
  /** config.toml text (default TEST_CONFIG) */
  config?: string
}

/**
 * A real herdr-core of a test's own: refused outside runtime-test, started with `server start` in a
 * folder of its own, its core and holder pids recorded, and stopped through stopTestCores so a leak is
 * reported, never hidden.
 */
export async function startTestCore(options: StartTestCoreOptions = {}): Promise<StartedTestCore> {
  assertPrivateRuntime()
  const bin = options.bin ?? testHcBin()
  const { root, env } = coreFolder(options.base, { HC_SETTLE_MS: '0', ...options.env })
  mkdirSync(join(root, 'config', 'herdr-core'), { recursive: true, mode: 0o700 })
  writeFileSync(join(root, 'config', 'herdr-core', 'config.toml'), options.config ?? TEST_CONFIG)
  const started = await hcCommand(bin, ['server', 'start'], env)
  if (started.exit !== 0) {
    rmSync(root, { recursive: true, force: true })
    throw new Error(`hc server start exited ${started.exit}: ${started.err.trim()}`)
  }
  const core: StartedTestCore = {
    bin,
    root,
    env,
    socket: env['HC_SOCKET']!,
    pids: await corePids(bin, env),
    hc: (args) => hcCommand(bin, args, env),
    connect: (connectionOptions = {}) => new HcConnection(() => socketTransport(env['HC_SOCKET']!), connectionOptions),
    stop: () => {
      stopping ??= (async () => {
        if (surelyRuns(core)) core.pids = [...new Set([...core.pids, ...(await corePids(bin, env).catch(() => []))])]
        const { killed, unproven, socketsLeft } = await stopTestCores(bin, [core])
        const alive = core.pids.filter(pidAlive)
        if (alive.length === 0) rmSync(root, { recursive: true, force: true })
        return { pids: core.pids, killed, unproven, alive, socketGone: socketsLeft.length === 0, rootGone: !existsSync(root) }
      })()
      return stopping
    },
  }
  let stopping: Promise<StopReport> | null = null
  return core
}
