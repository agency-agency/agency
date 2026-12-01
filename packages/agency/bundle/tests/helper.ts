// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/cli/tests/plugin-compatibility.expected.e2e.ts (a launcher started as a
// child process with a scratch AGENCY_HOME, its exit code and output asserted); agency-agency/agency@0c1631b (nov-spike)
// scripts/lib/ (the proof's scratch root); ../tests/core.expected.e2e.ts (the start-and-stop helper); cordis-accounts@8072e55
// packages/host-plugin/test/host-plugin.test.ts:285-310 (the device-code sign-in, `login` below); Orca
// skill-guides/orca-cli/references/plugins.md (a third-party install answers with the exact command to re-run with
// `--approve`, `approved` below). Here the binary under test comes from AGENCY_BIN, one scratch root holds HOME, the XDG
// folders and TMPDIR so every write can be listed, the core's standard output and error are kept, and a core leaves nothing
// running when its test ends. A Git repository in a scratch folder is reached through `url.<file URL>.insteadOf` in the
// sandbox's own `~/.gitconfig`, which both the reading before an install (it runs Git without the caller's GIT_ variables)
// and pnpm use.
import { spawn, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { onTestFinished } from 'vitest'
import type { FakeService } from '../../account/tests/helpers.ts'

/** The repository root, for the default binary and the fixtures. */
const root = fileURLToPath(new URL('../../../../', import.meta.url))

/** Fixtures the chain suites copy into a scratch checkout. */
export const fixtures = fileURLToPath(new URL('./chain/fixtures/', import.meta.url))

/**
 * The binary under test: `AGENCY_BIN` (a path to an `agency` executable, such as a Nix store path's `bin/agency`), else the
 * built launcher run as `node --expose-internals apps/cli/lib/bin.js`.
 * @returns the command and the arguments that come before the command line a person types.
 */
export function binary(): { command: string; args: string[] } {
  const given = process.env.AGENCY_BIN
  if (given !== undefined && given !== '') return { command: given, args: [] }
  return { command: process.execPath, args: ['--expose-internals', join(root, 'apps', 'cli', 'lib', 'bin.js')] }
}

/** A scratch root: one folder that holds the home, the XDG folders, TMPDIR and the checkouts a suite makes. */
export interface Sandbox {
  root: string
  /** $HOME. */
  home: string
  /** $AGENCY_HOME, the core's home. */
  agencyHome: string
  /** $XDG_RUNTIME_DIR. */
  run: string
  /** TMPDIR. */
  tmp: string
  /** Plugin checkouts and other inputs the suite writes itself; the core is never asked to write here. */
  work: string
  socket: string
  env: NodeJS.ProcessEnv
}

/**
 * A fresh scratch root with its own home, runtime folder and TMPDIR. It sits directly under /tmp so that the socket path
 * stays under the length limit on Linux and macOS.
 * @param extra - environment added to the child processes'.
 * @returns the sandbox; `destroy` is called by the suite's `afterAll`.
 */
export function sandbox(extra: NodeJS.ProcessEnv = {}): Sandbox & { destroy(): void } {
  const base = mkdtempSync(join(realpathSync('/tmp'), 'agp-'))
  const box: Sandbox = {
    root: base, home: join(base, 'home'), agencyHome: join(base, 'home', '.agency', 'core'), run: join(base, 'run'),
    tmp: join(base, 'tmp'), work: join(base, 'work'), socket: join(base, 'run', 'agency-core', 'default.sock'), env: {},
  }
  for (const dir of [box.home, box.run, box.tmp, box.work, join(base, 'config'), join(base, 'data'), join(base, 'state'), join(base, 'cache')]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.AGENCY_CORE_SOCKET
  delete env.AGENCY_HOME
  delete env.AGENCY_INDEX_URL
  Object.assign(env, {
    HOME: box.home, XDG_RUNTIME_DIR: box.run, XDG_CONFIG_HOME: join(base, 'config'), XDG_DATA_HOME: join(base, 'data'),
    XDG_STATE_HOME: join(base, 'state'), XDG_CACHE_HOME: join(base, 'cache'), TMPDIR: box.tmp,
  }, extra)
  // The core's home is the default one, $HOME/.agency/core: no AGENCY_HOME is set, so the default rule is what is proved.
  box.env = env
  return Object.assign(box, { destroy: () => { rmSync(base, { recursive: true, force: true }) } })
}

export interface Result { stdout: string; stderr: string; status: number | null }

/**
 * `agency …` from a second process. It is killed when the test ends, so a hang fails the test at the configuration's timeout.
 * @param box - the sandbox whose environment the call has.
 * @param args - what a person types after `agency`.
 * @returns what it printed and its exit code.
 */
export function agency(box: Sandbox, ...args: string[]): Promise<Result> {
  const bin = binary()
  const child = spawn(bin.command, [...bin.args, ...args], { env: box.env, stdio: ['ignore', 'pipe', 'pipe'] })
  // Inside a test the call is killed when the test ends; in a hook it ends on its own.
  try { onTestFinished(() => { child.kill('SIGKILL') }) } catch { /* called from a hook */ }
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  return new Promise(resolve => child.once('close', status => { resolve({ stdout, stderr, status }) }))
}

/** `agency <verb> … --json`: the whole answer as JSON, a refusal's too (without `--json` a refusal is said in words); the exit code is returned beside it. */
export async function ask(box: Sandbox, ...args: string[]): Promise<{ json: unknown; result: Result }> {
  const result = await agency(box, ...args, '--json')
  let json: unknown
  try { json = JSON.parse(result.stdout) } catch { json = undefined }
  return { json, result }
}

/** What a third-party install or update answers first: `approval-required`, with the second command as the words after `agency`. */
interface ApprovalAsked { code?: string; approval?: { next?: string[]; token?: string } }

/**
 * `agency <verb> …` of a plugin agency's index does not list, as a person runs it: the first call must answer
 * `approval-required` (exit 1, nothing written), then the command it printed is run as printed.
 * @param box - the sandbox.
 * @param args - what a person types after `agency` the first time.
 * @returns the second call's answer and exit code, and the first call's.
 */
export async function approved(box: Sandbox, ...args: string[]): Promise<{ json: unknown; result: Result; first: { json: unknown; result: Result } }> {
  const first = await ask(box, ...args)
  const answer = first.json as { error?: ApprovalAsked; result?: { error?: ApprovalAsked } } | undefined
  const asked = answer?.error ?? answer?.result?.error
  const next = asked?.approval?.next
  if (first.result.status !== 1 || asked?.code !== 'approval-required' || next === undefined) {
    throw new Error(`agency ${args.join(' ')} did not ask for approval (exit ${String(first.result.status)}): ${first.result.stdout}${first.result.stderr}`)
  }
  return { ...await ask(box, ...next), first }
}

/**
 * Point agency's own index at `url` for the next core this sandbox starts: AGENCY_INDEX_URL in its environment, which the
 * core reads when it starts (standing at install and update, the store verbs' default index, the standing
 * `plugin_market.show` prints and `status`). Every suite that installs from Git or signs in does, so no suite reads the
 * real index. The store row's list of indexes is a person's, set apart with `settings.update plugin-market`.
 * @throws when a core of this sandbox is running, since it would not see the change.
 */
export function useIndex(box: Sandbox, url: string): void {
  if (existsSync(box.socket)) throw new Error('useIndex: a core of this sandbox is running; it reads AGENCY_INDEX_URL only when it starts')
  box.env.AGENCY_INDEX_URL = url
}

/**
 * Write the sandbox's `~/.gitconfig`: each address (every spelling Git is asked for) goes to a repository folder, over
 * file://, which the reading before an install allows only when this configuration does.
 * @param box - the sandbox.
 * @param routes - an address, as Git is asked for it, to the folder of the repository it reaches.
 * @returns the file's path.
 */
export function routeGit(box: Sandbox, routes: Record<string, string>): string {
  const path = join(box.home, '.gitconfig')
  const text = Object.entries(routes).map(([address, folder]) => `[url "${pathToFileURL(folder).href}"]\n\tinsteadOf = ${address}\n`).join('')
  writeFileSync(path, `${text}[protocol "file"]\n\tallow = always\n`)
  return path
}

let closed: Promise<string> | undefined

/**
 * An address for agency's index that nothing answers: a loopback port that this call opened and closed again, so no port
 * number is written in a test and nothing listens on it. A signed-in suite that is not about standing gives it to
 * `useIndex`, so no core reads the real index: `status` then shows every plugin that is not a folder as third-party and
 * says the index could not be read. One address for the whole file.
 */
export function closedIndex(): Promise<string> {
  closed ??= new Promise<string>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => { resolve(`http://127.0.0.1:${String(port)}/index.json`) })
    })
  })
  return closed
}

export interface Core { child: ChildProcess; exit: Promise<number | null>; stdout: () => string; stderr: () => string; pid: number }

/**
 * Bare `agency` in the background, in its own process group; resolves once its socket exists.
 * @param box - the sandbox.
 * @param args - launcher arguments (none for a bare start).
 * @returns the core. It is stopped by `stopCore`, and killed with its children when the process ends if a suite forgot.
 */
export async function startCore(box: Sandbox, ...args: string[]): Promise<Core> {
  const bin = binary()
  const child = spawn(bin.command, [...bin.args, ...args], { env: box.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  const exit = new Promise<number | null>(resolve => child.once('exit', code => { resolve(code) }))
  let exited = false
  void exit.then(() => { exited = true })
  while (!existsSync(box.socket)) {
    if (exited) throw new Error(`the core exited before listening:\n${stdout}${stderr}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return { child, exit, stdout: () => stdout, stderr: () => stderr, pid: child.pid! }
}

/**
 * Stop a core with `signal` and wait for it; whatever of its process group is left (a pnpm it was running) is killed.
 * @returns the exit code.
 */
export async function stopCore(core: Core | undefined, signal: NodeJS.Signals = 'SIGINT'): Promise<number | null> {
  if (core === undefined) return null
  core.child.kill(signal)
  const code = await core.exit
  try { process.kill(-core.pid, 'SIGKILL') } catch { /* nothing of the group is left */ }
  return code
}

/** Whether a process with this id is alive. */
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** Poll `read` until `done` accepts its answer; the suite's own timeout ends a wait that never finishes. */
export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, pause = 100): Promise<T> {
  for (;;) {
    const value = await read()
    if (done(value)) return value
    await new Promise(resolve => setTimeout(resolve, pause))
  }
}

/** A fixture plugin copied into the sandbox's work folder; returns its absolute path. */
export function checkout(box: Sandbox, fixture: string, as = fixture): string {
  const target = join(box.work, as)
  cpSync(join(fixtures, fixture), target, { recursive: true })
  return target
}

/**
 * Every file and folder below `dir`, as paths relative to it, with the size of each file. Used before and after a run to
 * say what the run wrote.
 * @returns a map from path (with `/` separators) to size, or -1 for a folder, a socket or a link.
 */
export function snapshot(dir: string): Map<string, number> {
  const found = new Map<string, number>()
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const full = join(folder, name)
      const info = lstatSync(full)
      found.set(relative(dir, full).split(sep).join('/'), info.isFile() ? info.size : -1)
      if (info.isDirectory()) walk(full)
    }
  }
  walk(dir)
  return found
}

/** Paths in `after` that are not in `before`, or whose size differs. */
export function written(before: Map<string, number>, after: Map<string, number>): string[] {
  return [...after].filter(([path, size]) => before.get(path) !== size).map(([path]) => path).sort()
}

/** `agency <verb> …` whose answer is JSON: the parsed answer when the call succeeded, else undefined. */
export async function verb(box: Sandbox, ...args: string[]): Promise<Record<string, unknown> | undefined> {
  const { json, result } = await ask(box, ...args)
  return result.status === 0 ? json as Record<string, unknown> : undefined
}

export interface TreeRow { entryId: string; moduleName: string; enabled: string; fiberPhase: string; diagnostic: string }

/**
 * The rows `agency tree` prints, read by the column starts of its header line (a phase such as "failed to import" has spaces).
 * @param stdout - what `agency tree` printed.
 * @returns one object per row, by entry id.
 */
export function treeRows(stdout: string): Map<string, TreeRow> {
  const [header = '', ...lines] = stdout.split('\n')
  const names = ['entryId', 'moduleName', 'enabled', 'fiberPhase', 'diagnostic'] as const
  const starts = names.map(name => header.indexOf(name))
  const rows = new Map<string, TreeRow>()
  for (const line of lines) {
    if (line.trim() === '') continue
    const cells = starts.map((start, i) => line.slice(start, starts[i + 1] ?? line.length).trim())
    const [entryId = '', moduleName = '', enabled = '', fiberPhase = '', diagnostic = ''] = cells
    rows.set(entryId, { entryId, moduleName, enabled, fiberPhase, diagnostic })
  }
  return rows
}

/** The rows of `agency tree` now. */
export async function tree(box: Sandbox): Promise<Map<string, TreeRow>> {
  const result = await agency(box, 'tree')
  if (result.status !== 0) throw new Error(`agency tree exited ${String(result.status)}: ${result.stderr}`)
  return treeRows(result.stdout)
}

/** How long a suite waits to be sure that nothing happens (a source edit that must not reload); the product has no such number. */
export const QUIET = 3000

/** Wait `ms` milliseconds. */
export const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** The hand-edited overlay at the root of the core's home. */
export function overlayPath(box: Sandbox): string {
  return join(box.agencyHome, 'cordis.patch.yml')
}

/**
 * `agency login` as a person runs it, approved on the account service's `fakeService`: the address it prints, then
 * its output and exit code once the device is registered.
 */
export async function login(box: Sandbox, svc: Pick<FakeService, 'approve'>): Promise<{ address: string; stdout: string; stderr: string; status: number | null }> {
  const bin = binary()
  const child = spawn(bin.command, [...bin.args, 'login'], { env: box.env, stdio: ['ignore', 'pipe', 'pipe'] })
  onTestFinished(() => { child.kill('SIGKILL') })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  const ended = new Promise<number | null>(resolve => child.once('close', code => { resolve(code) }))
  const address = await new Promise<string>((resolve) => {
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      const found = /\nTo authenticate, visit:\n\n\t(\S+)\n\n/.exec(stderr)
      if (found) resolve(found[1]!)
    })
  })
  svc.approve(new URL(address).searchParams.get('user_code')!)
  const status = await ended
  return { address, stdout, stderr, status }
}
