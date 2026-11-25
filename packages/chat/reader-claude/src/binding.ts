// Derived from devswha/ovis@741a7f1d (MIT), server/claude-store.ts
// Port: claudeProjectDir with its Java-hashCode suffix, the sessions/<pid>.json record check against
// /proc/<pid>/stat, and the no-follow small-file read (Linux only); plus factory-floor's locate order (labels first).
// Read-only everywhere: nothing here writes, creates or renames a file in a Claude store.
import { constants } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'

/** Labels the floor writes when it binds a worker to its transcript (plan P3 §3.1). */
export const LABEL_SESSION = 'ff.chat.session'
export const LABEL_CONFIG = 'ff.chat.config'
export const LABEL_HARNESS = 'ff.chat.harness'

const MAX_PROJECT_NAME = 200
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SESSION_FILE_MAX = 16 * 1024

/** Java's String.hashCode, which Claude Code uses for the suffix of a long project name. */
export function stringHash(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (hash << 5) - hash + text.charCodeAt(i) | 0
  return hash
}

/** The directory name Claude Code gives a working folder under `<configDir>/projects/`. */
export function claudeProjectDir(cwd: string): string {
  const name = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  if (name.length <= MAX_PROJECT_NAME) return name
  return `${name.slice(0, MAX_PROJECT_NAME)}-${Math.abs(stringHash(cwd)).toString(36)}`
}

/** `<configDir>/projects/<projectDir>/<sessionId>.jsonl` */
export function transcriptPath(configDir: string, cwd: string, sessionId: string): string {
  return join(configDir, 'projects', claudeProjectDir(cwd), `${sessionId}.jsonl`)
}

export function defaultConfigDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env['CLAUDE_CONFIG_DIR'] || join(home, '.claude')
}

export function isSessionId(text: unknown): text is string {
  return typeof text === 'string' && UUID.test(text)
}

/**
 * A small file Claude Code keeps, or null when it is no regular file, is not ours, or holds more than `max` bytes.
 * Non-blocking and no symlinks: a FIFO or a link in its place must not hang or redirect the read.
 */
export async function readSmallFile(path: string, max = SESSION_FILE_MAX): Promise<string | null> {
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  } catch { return null }
  try {
    const info = await file.stat()
    const uid = typeof process.getuid === 'function' ? process.getuid() : info.uid
    if (!info.isFile() || info.uid !== uid) return null
    const bytes = Buffer.alloc(max + 1)
    let length = 0
    // One read may return less than the file holds; only a read of nothing is its end.
    for (;;) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length)
      if (bytesRead === 0) break
      length += bytesRead
      if (length === bytes.length) return null
    }
    return bytes.subarray(0, length).toString('utf8')
  } finally { await file.close() }
}

/** Field 22 of /proc/<pid>/stat (starttime, in clock ticks), read after the command's closing ") ". */
export async function procStart(pid: number, procRoot = '/proc'): Promise<string | null> {
  try {
    const text = await readFile(join(procRoot, String(pid), 'stat'), 'utf8')
    return text.slice(text.lastIndexOf(') ') + 2).split(' ')[19] ?? null
  } catch { return null }
}

export interface SessionRecord { pid: number; kind: string; sessionId: string; procStart: string; cwd?: string }

/**
 * Claude's own PID record (`<configDir>/sessions/<pid>.json`), accepted only when it names this pid, is
 * interactive, holds a session UUID, and its procStart equals the live process's start (a reused pid is refused).
 * Read again on every ask: /clear and resume change the session inside one process.
 */
export async function readSessionFile(configDir: string, pid: number, procRoot = '/proc'): Promise<SessionRecord | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  const text = await readSmallFile(join(configDir, 'sessions', `${pid}.json`))
  if (text === null) return null
  let r: Record<string, unknown>
  try {
    const v: unknown = JSON.parse(text)
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null
    r = v as Record<string, unknown>
  } catch { return null }
  if (r.pid !== pid || r.kind !== 'interactive' || !isSessionId(r.sessionId) || typeof r.procStart !== 'string' || !/^\d+$/.test(r.procStart)) return null
  if (await procStart(pid, procRoot) !== r.procStart) return null
  return { pid, kind: r.kind, sessionId: r.sessionId, procStart: r.procStart, ...(typeof r.cwd === 'string' ? { cwd: r.cwd } : {}) }
}

/** CLAUDE_CONFIG_DIR from a process's environment, '' when exported empty, null when absent or unreadable. */
export async function procConfigDir(pid: number, procRoot = '/proc'): Promise<string | null> {
  let raw: Buffer
  try { raw = await readFile(join(procRoot, String(pid), 'environ')) } catch { return null }
  for (const entry of raw.toString('utf8').split('\0')) {
    if (entry.startsWith('CLAUDE_CONFIG_DIR=')) return entry.slice('CLAUDE_CONFIG_DIR='.length)
  }
  return null
}

async function isFile(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile() } catch { return false }
}

/** A session's transcript: the project dir of `cwd` first, else any project holding `<sessionId>.jsonl`. */
export async function findTranscript(configDir: string, sessionId: string, cwds: readonly (string | undefined)[]): Promise<string | undefined> {
  for (const cwd of cwds) {
    if (!cwd) continue
    const path = transcriptPath(configDir, cwd, sessionId)
    if (await isFile(path)) return path
  }
  let dirs: string[]
  try { dirs = await readdir(join(configDir, 'projects')) } catch { return undefined }
  for (const dir of dirs.sort()) {
    const path = join(configDir, 'projects', dir, `${sessionId}.jsonl`)
    if (await isFile(path)) return path
  }
  return undefined
}

export interface LocateOptions { env?: NodeJS.ProcessEnv; home?: string; procRoot?: string }

/**
 * Where a worker's Claude transcript is. First the binding labels the floor wrote at launch (ff.chat.session and
 * ff.chat.config); then the session file of the foreground pid, with the config dir from that process's own
 * CLAUDE_CONFIG_DIR, else ~/.claude. A labelled session whose file does not exist yet still answers its expected
 * path: Claude creates it at the first prompt. Read-only.
 */
export async function locateClaude(probe: WorkerProbe, opts: LocateOptions = {}): Promise<TranscriptRef | undefined> {
  const home = opts.home ?? homedir()
  const procRoot = opts.procRoot ?? '/proc'
  const labels = probe.labels ?? {}
  const labelled = labels[LABEL_SESSION]
  if (isSessionId(labelled)) {
    const configDir = labels[LABEL_CONFIG] || defaultConfigDir(opts.env ?? {}, home)
    const found = await findTranscript(configDir, labelled, [probe.cwd])
    const path = found ?? (probe.cwd ? transcriptPath(configDir, probe.cwd, labelled) : undefined)
    if (path) return { harness: 'claude', path, sessionId: labelled, configDir, ...(probe.cwd ? { cwd: probe.cwd } : {}) }
  }
  if (probe.pid === undefined) return undefined
  const exported = await procConfigDir(probe.pid, procRoot)
  const configDir = exported ? exported : join(home, '.claude')
  const session = await readSessionFile(configDir, probe.pid, procRoot)
  if (session === null) return undefined
  const path = await findTranscript(configDir, session.sessionId, [session.cwd, probe.cwd])
  if (!path) return undefined
  const cwd = session.cwd ?? probe.cwd
  return { harness: 'claude', path, sessionId: session.sessionId, configDir, ...(cwd ? { cwd } : {}) }
}
