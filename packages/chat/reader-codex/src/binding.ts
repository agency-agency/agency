// Derived from devswha/ovis@741a7f1d (MIT), server/codex.ts
// Changed: the binding rules only (ROLLOUT_NAME, rolloutThread, interactiveCodexRollout, store containment, the
// rollout header read, the open-descriptor scan, CODEX_HOME from the process environment, resumedThread), for Linux
// and Node, without Codex's SQLite store and without any screen matching. The header-time fallback is factory-floor's.
import { constants } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { jobProcessesBelow } from '@factory-floor/hc-client'
import { processArgv, processDescriptors, processEnviron, processStartedAt } from '@factory-floor/chat-model/proc'
import { CHAT_LABELS } from '@factory-floor/chat-model/labels'
import type { TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'

type RecordValue = Record<string, unknown>
const record = (value: unknown): RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The thread UUID a canonical rollout name carries: `rollout-<time>-<thread>.jsonl`, or a
 * paginated rollout's `rollout-<time>-<thread>_<segment>.jsonl` (Codex 0.156).
 */
export const ROLLOUT_NAME = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\.jsonl$/i

/** The thread a rollout file's name carries (ROLLOUT_NAME), in lower case, or null for another name. */
export function rolloutThread(path: string): string | null {
  return ROLLOUT_NAME.exec(basename(path))?.[1]?.toLowerCase() ?? null
}

/**
 * Whether a rollout's session_meta payload makes it an interactive conversation of its own. Interactive is a TUI's
 * (`cli`) or an editor's (`vscode`) thread; an older Codex wrote no source, thread_source or session_id, and such a
 * header still counts. A child names its parent (`parent_thread_id`, a subagent source object, `thread_source` other
 * than `user`, `agent_role`) and is never one, even when its own id matches its file.
 *
 * `id` and `session_id`, when present (null included), must be strings that name the same thread, and with a
 * canonical file name that file's UUID, in any letter case.
 */
export function interactiveCodexRollout(payload: unknown, fileName: string): boolean {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return false
  const meta = payload as RecordValue
  const present = (value: unknown) => value !== undefined && value !== null
  if (present(meta.source) && meta.source !== 'cli' && meta.source !== 'vscode') return false
  if (present(meta.thread_source) && meta.thread_source !== 'user') return false
  if (present(meta.parent_thread_id) || present(meta.agent_role)) return false
  // a child marker may be null; an identity that is there must name a thread
  const ids = [meta.id, meta.session_id].filter((id) => id !== undefined)
  if (ids.some((id) => typeof id !== 'string')) return false
  const key = (id: string) => UUID.test(id) ? id.toLowerCase() : id
  const named = ROLLOUT_NAME.exec(fileName)?.[1]?.toLowerCase()
  return (ids as string[]).every((id) => key(id) === (named ?? key(ids[0] as string)))
}

/** Whether the canonical `file` lies inside the canonical store `root` (Linux paths: exact after the root). */
export function rolloutInsideStore(root: string, file: string): boolean {
  const base = resolve(root)
  const inside = base.endsWith(sep) ? base : `${base}${sep}`
  const path = resolve(file)
  return path.length > inside.length && path.startsWith(inside)
}

/** The session_meta record a rollout starts with, or null (another first record, unreadable, a header over 256 KiB). */
export async function readRolloutHeader(path: string): Promise<RecordValue | null> {
  let file
  try { file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK) } catch { return null }
  try {
    const buffer = Buffer.alloc(256 * 1024)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    const end = buffer.subarray(0, bytesRead).indexOf(0x0a)
    if (end === -1 && bytesRead === buffer.length) return null
    const header = record(JSON.parse(buffer.subarray(0, end === -1 ? bytesRead : end).toString('utf8')))
    return header.type === 'session_meta' ? header : null
  } catch { return null } finally { await file.close() }
}

/** File access is constrained by canonical paths, including symlink targets: a rollout inside `<home>/sessions`, an interactive thread's. */
export async function codexRolloutPath(path: string, codexHome: string): Promise<string | null> {
  try {
    const canonical = await realpath(path)
    if (!rolloutInsideStore(await realpath(join(codexHome, 'sessions')), canonical) || !canonical.endsWith('.jsonl')) return null
    if (!(await stat(canonical)).isFile()) return null
    const header = await readRolloutHeader(canonical)
    // A child Codex can be in the foreground process group too. Its rollout is not the conversation of the parent TUI.
    if (header === null || !interactiveCodexRollout(header.payload, basename(canonical))) return null
    return canonical
  } catch { return null }
}

/**
 * The store a process's Codex writes to, as far as its environment tells it for certain: the absolute CODEX_HOME it
 * names, else `.codex` in the absolute HOME it names, else null. Codex reads an empty CODEX_HOME as none.
 */
export function codexHomeOf(environ: readonly string[]): string | null {
  const named = environ.find((entry) => entry.startsWith('CODEX_HOME='))?.slice(11) ?? ''
  const home = environ.find((entry) => entry.startsWith('HOME='))?.slice(5) ?? null
  if (named === '') return home !== null && isAbsolute(home) ? join(home, '.codex') : null
  return isAbsolute(named) ? named : null
}

/** Codex subcommands that run no interactive session (and so own no chat rollout). */
// (codex 0.169.0 `codex --help`: review, plugin, remote-control, update, doctor, queue, archive, delete, migrate-*,
// unarchive and exec-server join the older list; agents, resume and fork open or continue an interactive session)
const NOT_A_SESSION = new Set(['login', 'logout', 'mcp', 'mcp-server', 'app-server', 'completion', 'debug', 'apply', 'a', 'sandbox', 'help',
  'exec', 'e', 'review', 'plugin', 'remote-control', 'update', 'doctor', 'queue', 'archive', 'delete', 'migrate-rollouts', 'migrate-nfs-db',
  'unarchive', 'exec-server', 'proto', 'cloud', 'features', 'generate-ts', '--version', '-V', '--help', '-h'])

/** The Codex CLI starting a session: the native `codex` binary, or node running Codex's npm launcher; not a non-session subcommand. */
export function isCodexProcess(argv: readonly unknown[]): boolean {
  if (!argv.every((word) => typeof word === 'string')) return false
  const words = argv as readonly string[]
  let rest: readonly string[]
  if (basename(words[0] ?? '') === 'codex') rest = words.slice(1)
  else if (/(?:^|\/)node$/.test(words[0] ?? '') && /\/@openai\/codex\/bin\/codex\.js$|\/bin\/codex$/.test(words[1] ?? '')) rest = words.slice(2)
  else return false
  const first = rest.find((word) => !word.startsWith('-') || NOT_A_SESSION.has(word))
  return first === undefined || !NOT_A_SESSION.has(first)
}

/** The thread a `codex resume <thread>` (or `codex fork <thread>`) launch names, in lower case, or null. */
export function resumedThread(argv: readonly string[]): string | null {
  for (let i = 0; i + 1 < argv.length; i++) {
    if ((argv[i] === 'resume' || argv[i] === 'fork') && UUID.test(argv[i + 1]!)) return argv[i + 1]!.toLowerCase()
  }
  return null
}

export interface CodexProbes {
  environ(pid: number): Promise<string[] | null>
  argv(pid: number): Promise<string[] | null>
  descriptors(pid: number): Promise<{ fd: string; target: string }[] | null>
  startedAt(pid: number): number | null
  /** every descendant, in any process group (the TUI's managed app-server daemon has its own group) */
  below(pid: number): Promise<{ pid: number; argv: string[] }[] | null>
}
export const procProbes: CodexProbes = {
  environ: processEnviron, argv: processArgv, descriptors: (pid) => processDescriptors(pid, 512), startedAt: processStartedAt,
  below: (pid) => jobProcessesBelow(pid, { sameGroup: false }),
}

/** The interactive rollouts of `home` that the processes hold open (a writing Codex keeps its rollout open). */
export async function openRollouts(pids: readonly number[], home: string, probes: CodexProbes = procProbes): Promise<Set<string>> {
  const out = new Set<string>()
  for (const pid of pids) {
    for (const { target } of (await probes.descriptors(pid)) ?? []) {
      if (!target.endsWith('.jsonl')) continue
      const path = await codexRolloutPath(target, home)
      if (path !== null) out.add(path)
    }
  }
  return out
}

/** Local `YYYY/MM/DD` folder names for every day from `fromMs` to `toMs` (at most `maxDays`, newest first). */
function dayFolders(fromMs: number, toMs: number, maxDays = 31): string[] {
  const out: string[] = []
  const day = new Date(toMs)
  day.setHours(0, 0, 0, 0)
  const from = new Date(fromMs)
  from.setHours(0, 0, 0, 0)
  while (day.getTime() >= from.getTime() && out.length < maxDays) {
    out.push(`${day.getFullYear()}/${String(day.getMonth() + 1).padStart(2, '0')}/${String(day.getDate()).padStart(2, '0')}`)
    day.setDate(day.getDate() - 1)
  }
  return out
}

/** The rollout of a known thread (the `floor.chat.session` label, or a resume argument): newest day folders first, then all. */
export async function findRolloutByThread(home: string, thread: string, now = Date.now()): Promise<string | null> {
  if (!UUID.test(thread)) return null
  const want = thread.toLowerCase()
  const sessions = join(home, 'sessions')
  const look = async (folder: string): Promise<string | null> => {
    const names = await readdir(join(sessions, folder)).catch(() => [] as string[])
    // the canonical rollout, not a later paginated segment, is the thread's first file
    for (const name of names.sort()) if (rolloutThread(name) === want) return codexRolloutPath(join(sessions, folder, name), home)
    return null
  }
  for (const folder of dayFolders(now - 7 * 86_400_000, now + 86_400_000)) { const hit = await look(folder); if (hit) return hit }
  for (const y of (await readdir(sessions).catch(() => [] as string[])).sort().reverse()) {
    for (const m of (await readdir(join(sessions, y)).catch(() => [] as string[])).sort().reverse()) {
      for (const d of (await readdir(join(sessions, y, m)).catch(() => [] as string[])).sort().reverse()) {
        const hit = await look(`${y}/${m}/${d}`)
        if (hit) return hit
      }
    }
  }
  return null
}

/**
 * The interactive rollouts of `cwd` whose header time is at or after `sinceMs` (less a 2 s clock slack), earliest
 * first. A Codex writes its header when its session starts, so the earliest one after a process's start is that
 * process's own, unless another Codex started in the same folder in between (the caller refuses to choose then).
 */
export async function rolloutsSince(home: string, cwd: string, sinceMs: number, now = Date.now()): Promise<{ path: string; thread: string; startedMs: number }[]> {
  const sessions = join(home, 'sessions')
  const out: { path: string; thread: string; startedMs: number }[] = []
  for (const folder of dayFolders(sinceMs - 86_400_000, now + 86_400_000)) {
    for (const name of await readdir(join(sessions, folder)).catch(() => [] as string[])) {
      const thread = rolloutThread(name)
      if (thread === null) continue
      const path = join(sessions, folder, name)
      const st = await stat(path).catch(() => null)
      if (st === null || st.mtimeMs < sinceMs - 60_000) continue
      const header = await readRolloutHeader(path)
      const payload = record(header?.payload)
      const startedMs = Date.parse(String(payload.timestamp ?? header?.timestamp ?? ''))
      if (!Number.isFinite(startedMs) || startedMs < sinceMs - 2_000) continue
      if (typeof payload.cwd !== 'string' || resolve(payload.cwd) !== resolve(cwd)) continue
      const canonical = await codexRolloutPath(path, home)
      if (canonical !== null) out.push({ path: canonical, thread, startedMs })
    }
  }
  return out.sort((a, b) => a.startedMs - b.startedMs)
}

export type CodexLocate =
  | { kind: 'bound'; by: 'label' | 'open-rollout' | 'resume' | 'header'; ref: TranscriptRef }
  | { kind: 'not-started' }
  | { kind: 'unavailable'; reason: string }

function refOf(path: string, home: string, cwd?: string): TranscriptRef {
  return { harness: 'codex', path, sessionId: rolloutThread(path) ?? basename(path, '.jsonl'), configDir: home, ...(cwd ? { cwd } : {}) }
}

/**
 * Find a worker's rollout, read-only. In order: the binding label (a thread fixed earlier); the one interactive
 * rollout held open in the terminal's Codex process tree; the thread a `codex resume <thread>` names; else the only
 * rollout of the worker's folder whose header time is at or after that Codex's start (the caller stores its thread in
 * the label, so the match is fixed at first sight). Two candidates, or none yet, bind nothing.
 *
 * Measured on codex 0.169.0 (26 Nov, C3): the TUI holds no rollout itself; its child `codex app-server --managed-daemon`
 * (own process group) holds the rollout and `thread-writer-locks/<thread>.lock`. That daemon serves every TUI of its
 * CODEX_HOME, so it may hold several rollouts (then the header rule picks among them), and a TUI started while another
 * one's daemon runs has no writer below it at all (then the header rule alone binds).
 */
export async function locateCodex(probe: WorkerProbe, probes: CodexProbes = procProbes, now = Date.now()): Promise<CodexLocate> {
  const labelled = probe.labels?.[CHAT_LABELS.session]
  const environ = probe.pid ? await probes.environ(probe.pid) : null
  const labelHome = probe.labels?.[CHAT_LABELS.config]
  const fallbackHome = labelHome ?? (environ ? codexHomeOf(environ) : null) ?? codexHomeOf([`HOME=${process.env.HOME ?? ''}`, `CODEX_HOME=${process.env.CODEX_HOME ?? ''}`])
  if (labelled) {
    if (fallbackHome === null) return { kind: 'unavailable', reason: 'no store' }
    const path = await findRolloutByThread(fallbackHome, labelled, now)
    return path ? { kind: 'bound', by: 'label', ref: refOf(path, fallbackHome, probe.cwd) } : { kind: 'unavailable', reason: 'labelled thread not in the store' }
  }
  if (!probe.pid) return { kind: 'unavailable', reason: 'no pid' }
  const head = { pid: probe.pid, argv: probe.argv ?? (await probes.argv(probe.pid)) ?? [] }
  const tree = [head, ...((await probes.below(probe.pid)) ?? [])]
  const codex = tree.filter((p) => isCodexProcess(p.argv))
  if (codex.length === 0) return { kind: 'unavailable', reason: 'no codex in front' }
  const homes = new Set<string>()
  for (const proc of codex) {
    const home = codexHomeOf((await probes.environ(proc.pid)) ?? [])
    if (home === null) return { kind: 'unavailable', reason: 'store unknown' }
    homes.add(home)
  }
  if (homes.size !== 1) return { kind: 'unavailable', reason: 'more than one store' }
  const home = [...homes][0]!
  // the TUI and everything below it, its managed daemon included
  const held = await openRollouts(tree.map((p) => p.pid), home, probes)
  if (held.size === 1) return { kind: 'bound', by: 'open-rollout', ref: refOf([...held][0]!, home, probe.cwd) }
  for (const proc of codex) {
    const thread = resumedThread(proc.argv)
    if (thread === null) continue
    const path = await findRolloutByThread(home, thread, now)
    return path ? { kind: 'bound', by: 'resume', ref: refOf(path, home, probe.cwd) } : { kind: 'unavailable', reason: 'resumed thread not in the store' }
  }
  const started = probes.startedAt(codex[0]!.pid)
  if (started === null || !probe.cwd) return { kind: 'unavailable', reason: 'start or folder unknown' }
  const found = await rolloutsSince(home, probe.cwd, started, now)
  // a shared daemon holds several: the one of them begun in this folder after this Codex started is its own
  const narrowed = held.size > 1 ? found.filter((f) => held.has(f.path)) : found
  if (narrowed.length === 1) return { kind: 'bound', by: held.size > 1 ? 'open-rollout' : 'header', ref: refOf(narrowed[0]!.path, home, probe.cwd) }
  if (held.size > 1) return { kind: 'unavailable', reason: 'more than one open rollout' }
  if (found.length === 0) return { kind: 'not-started' }
  // a second Codex session began in this folder after this one: the header alone cannot tell them apart
  return { kind: 'unavailable', reason: 'more than one rollout since the start' }
}
