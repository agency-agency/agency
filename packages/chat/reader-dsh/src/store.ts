// Derived from devswha/ovis@741a7f1d (MIT), server/dsh.ts
// Changed: the binding half only (store root, launcher match, lock binding, authorization, zstd frames, the read);
// Herdr's pane.process_info becomes a caller-given process list (hc foreground plus procfs), Bun's zstd stream
// node:zlib zstdDecompressSync, and the probes are injectable for the specs. projectDsh lives on as decoder.ts.
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { TRANSCRIPT_WINDOW_BYTES } from '@factory-floor/chat-model/api'
import { processAlive, processDescriptors, processEnviron, processStartTicks } from '@factory-floor/chat-model/proc'

/** The log cannot be shown; the page falls back to the terminal. `reason` is for logs and the page header. */
export class DshTranscriptUnavailable extends Error {
  readonly reason: string
  constructor(reason: string) { super(`dsh transcript unavailable: ${reason}`); this.reason = reason }
}
/** A dsh that holds no lock yet and started after this process: a new chat with nothing written. */
export class DshNotStarted extends Error {
  readonly identity: string
  constructor(identity: string) { super('dsh session not started'); this.identity = identity }
}
const unavailable = (reason: string): never => { throw new DshTranscriptUnavailable(reason) }

export type DshTranscript = { path: string; root: string; identity: string; sessionId: string }
export interface DshProcess { pid: number; argv: readonly unknown[] }
export interface DshProbes {
  environ(pid: number): Promise<string[] | null>
  startTicks(pid: number): string | null
  alive(pid: number): boolean
  descriptors(pid: number): Promise<{ fd: string; target: string }[] | null>
}
export const procProbes: DshProbes = { environ: processEnviron, startTicks: processStartTicks, alive: processAlive, descriptors: processDescriptors }

/**
 * This process's own start, in the same clock ticks as a process's: a TUI idle long enough releases its lock, so
 * a lock-free dsh that started before this process, or in the same clock tick, may have held one before we looked
 * and is no proven new chat.
 */
const ownStartTicks = processStartTicks(process.pid)
export const SELF_START: bigint | null = ownStartTicks === null ? null : BigInt(ownStartTicks)

const boundProcesses = new Set<string>()
export function forgetDshProcesses(): void { boundProcesses.clear() }

/** dsh-home-paths resolves DSH_HOME before ~/.dsh. Relative homes cannot be pinned after chdir. */
export function dshSessionsDirectory(environ: readonly string[]): string | null {
  const home = environ.find(word => word.startsWith('HOME='))?.slice(5)
  const override = environ.find(word => word.startsWith('DSH_HOME='))?.slice(9)
  let base = override !== undefined && override.trim() !== '' ? override : undefined
  if (base === undefined || base === '~' || base.startsWith('~/') || base.startsWith('~\\')) {
    if (!home || !isAbsolute(home)) return null
    base = base === undefined ? join(home, '.dsh') : join(home, base.slice(2))
  }
  return isAbsolute(base) ? join(resolve(base), 'sessions') : null
}

/** Authorize both physical encodings inside the canonical store before opening their bytes. */
export async function authorizeDshTranscript(path: string, sessions: string): Promise<DshTranscript | null> {
  try {
    const root = await realpath(sessions)
    const canonical = await realpath(path)
    const inside = relative(root, canonical)
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)
      || !/^session\.v4\.jsonl(?:\.zstd)?$/.test(basename(canonical))) return null
    const file = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      const st = await file.stat({ bigint: true })
      if (!st.isFile() || (process.getuid !== undefined && st.uid !== BigInt(process.getuid()))) return null
      return { path: canonical, root, identity: `${st.dev}:${st.ino}`, sessionId: basename(dirname(canonical)) }
    } finally { await file.close() }
  } catch { return null }
}

const NODE = /(?:^|\/)node$/
/** The Nix dsh package runs node under the name dsh (`dsh --expose-internals …/@deepseek-ai/dsh/lib/bin.js …`, measured on
 * 0.2.2-rc.5): that process is a launcher only when the package entry follows node's own flags. */
const RENAMED_NODE = /(?:^|\/)dsh$/
const DSH_ENTRY = /\/@deepseek-ai\/dsh\/lib\/bin\.js$/
/** The npm bin link (`…/bin/dsh`) or the package entry it points at (`…/@deepseek-ai/dsh/lib/bin.js`); a file merely named dsh is not one. */
const DSH_LAUNCHER = /\/bin\/dsh$|\/@deepseek-ai\/dsh\/lib\/bin\.js$/
/** dsh-tui's host process, which `dsh-tui` starts behind its two launcher shims and which holds the session lock. */
const DSH_TUI_HOST = /\/@deepseek-harness-tui\/dsh-tui\/lib\/(?:[\w.-]+\/)*host-entry\.js$/
/** Shipped profiles that serve a browser or a protocol client, not a chat in this terminal. */
const SERVICE_PROFILES = new Set(['web', 'sdk', 'sdk-minimal', 'acp'])
/** Launcher modes that print or install and exit without booting a session. */
const NOT_A_SESSION = new Set(['--dump-config', '--dump-default-config', '--dump-config-schema', '--help', '-h', '--version', '-V'])

/**
 * The dsh launcher booting a chat profile: `node <…/bin/dsh | …/@deepseek-ai/dsh/lib/bin.js>`, then `--profile <name>`,
 * `--profile=<name>` or the profile name; or dsh-tui's host process
 * (`node …/@deepseek-harness-tui/dsh-tui/lib/…/host-entry.js`); or the Nix package's node, named dsh, on the package
 * entry (`dsh --expose-internals …/@deepseek-ai/dsh/lib/bin.js --profile headless …`). Node's own flags before the script
 * are skipped. Another program that only mentions dsh, plugin management, a config dump and the web/SDK/ACP service
 * profiles do not match.
 */
export function isDshProcess(argv: readonly unknown[]): boolean {
  if (!argv.every((word) => typeof word === 'string')) return false
  const words = argv as readonly string[]
  // the npm launcher is a node script: the kernel reports node in front of it, never the script alone
  const node = NODE.test(words[0] ?? '')
  if (!node && !RENAMED_NODE.test(words[0] ?? '')) return false
  // node's own flags (--expose-internals) come before the script
  let at = 1
  while (words[at]?.startsWith('-')) at++
  const script = words[at] ?? ''
  if (node && DSH_TUI_HOST.test(script)) return true
  if (!(node ? DSH_LAUNCHER : DSH_ENTRY).test(script)) return false
  const rest = words.slice(at + 1)
  if (rest.some((word) => NOT_A_SESSION.has(word))) return false
  const profile = rest[0] === '--profile' ? rest[1] : rest[0]?.startsWith('--profile=') ? rest[0].slice(10) : rest[0]
  return profile !== undefined && profile !== 'plugin' && /^[A-Za-z0-9][\w.-]*$/.test(profile) && !SERVICE_PROFILES.has(profile)
}

/**
 * A launch that names the session it continues: the TUIs' `--resume`/`--fork`, headless `--session-id`, or
 * dsh-tui's launcher, which hands `dsh-tui --resume` over in DSH_TUI_RESUME_SESSION. Such a process is never
 * shown as a new empty chat before its lock is seen.
 */
function explicitResume(argv: readonly unknown[], environ: readonly string[]): boolean {
  return argv.some((word) => typeof word === 'string' && /^(?:--resume|--fork|--session|--session-id|-r)(?:=|$)/.test(word))
    || environ.some((word) => /^DSH_TUI_RESUME_SESSION=\S/.test(word))
}

/**
 * A held lock binds the foreground process to its session; modification times do not. `procs` are the dsh candidates
 * of one terminal (hc's foreground process and the processes below it in its job). Exactly one locked session with a
 * readable log inside its store binds; anything else is unavailable. `selfStart`: this process's start tick, or
 * unknown; a lock-free dsh counts as new only when it started strictly after it.
 */
export async function resolveDshTranscript(procs: readonly DshProcess[], selfStart: bigint | null = SELF_START, probes: DshProbes = procProbes): Promise<DshTranscript> {
  if (process.platform !== 'linux') return unavailable('not linux')
  const found = new Map<string, DshTranscript>()
  /** every session a dsh process holds locked, readable or not: more than one is no binding */
  const lockedSessions = new Set<string>()
  const fresh: string[] = []
  let inspected = 0
  for (const proc of procs) {
    if (!Array.isArray(proc.argv) || !isDshProcess(proc.argv)) continue
    if (!proc.pid) return unavailable('no pid')
    const start = probes.startTicks(proc.pid)
    if (!start) {
      if (!probes.alive(proc.pid)) continue
      return unavailable('start unreadable')
    }
    try {
      if ((await stat(`/proc/${proc.pid}`)).uid !== process.getuid?.()) return unavailable('another user')
      const environ = await probes.environ(proc.pid)
      if (environ === null) return unavailable('environ unreadable')
      const sessions = dshSessionsDirectory(environ)
      if (sessions === null) return unavailable('no store')
      const candidates: DshTranscript[] = []
      const processLocks = new Set<string>()
      let held = false
      const descriptors = await probes.descriptors(proc.pid)
      if (descriptors === null) return unavailable('descriptors unreadable')
      for (const { target } of descriptors) {
        if (basename(target) !== 'session.lock' || !/^(?:session-)?[0-9a-f-]{36}$/i.test(basename(dirname(target)))) continue
        held = true
        const folder = dirname(await realpath(target))
        processLocks.add(folder)
        for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl']) {
          const path = join(folder, name)
          // Only an absent encoding permits trying the older one, never an unreadable or linked log.
          const present = await lstat(path).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
          })
          if (present === null) continue
          const authorized = await authorizeDshTranscript(path, sessions)
          // the log must be the locked session's own, not a link into another session of the store
          if (authorized === null || dirname(authorized.path) !== folder) return unavailable('log outside its lock')
          candidates.push(authorized)
          break
        }
      }
      const currentStart = probes.startTicks(proc.pid)
      if (currentStart === null) return unavailable('process gone while read')
      if (currentStart === start) {
        inspected++
        for (const folder of processLocks) lockedSessions.add(folder)
        const identity = `${proc.pid}:${start}`
        if (held) {
          if (boundProcesses.size >= 256) boundProcesses.delete(boundProcesses.values().next().value!)
          boundProcesses.add(identity)
        }
        for (const transcript of candidates) found.set(transcript.path, transcript)
        if (!held && !boundProcesses.has(identity) && selfStart !== null && BigInt(start) > selfStart && !explicitResume(proc.argv, environ)) fresh.push(identity)
      }
    } catch (error) {
      if (error instanceof DshTranscriptUnavailable) throw error
      // An unread recognized process still vetoes selection unless it demonstrably exited or was replaced.
      const currentStart = probes.startTicks(proc.pid)
      if (!probes.alive(proc.pid) || (currentStart !== null && currentStart !== start)) continue
      return unavailable('process unreadable')
    }
  }
  if (found.size === 0 && inspected === 1 && fresh.length === 1) throw new DshNotStarted(fresh[0]!)
  if (found.size !== 1 || lockedSessions.size !== 1) return unavailable(found.size === 0 ? 'no locked session' : 'more than one locked session')
  return [...found.values()][0]!
}

/**
 * The log of a known session id (the `floor.chat.session` label) under a store: `<sessions>/<project>/<id>/`, the plain
 * or the compressed encoding, authorized as a held lock's log is. One directory level is scanned; null when absent.
 */
export async function findDshSession(sessions: string, sessionId: string): Promise<DshTranscript | null> {
  if (!/^(?:session-)?[0-9a-f-]{36}$/i.test(sessionId)) return null
  let projects: string[]
  try { projects = await readdir(sessions) } catch { return null }
  for (const project of projects) {
    for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl']) {
      const path = join(sessions, project, sessionId, name)
      const present = await lstat(path).catch(() => null)
      if (present === null) continue
      return authorizeDshTranscript(path, sessions)
    }
  }
  return null
}

/** Ignore an unfinished final append, but reject malformed complete frames. Returns the length of the complete frames. */
export function completeDshFrames(bytes: Uint8Array): number {
  return dshFrameEnds(bytes).at(-1) ?? 0
}

/** The end offset of every complete zstd frame, in order; an unfinished final append is left out, a corrupt frame refused. */
export function dshFrameEnds(bytes: Uint8Array): number[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ends: number[] = []
  let end = 0
  while (end < b.length) {
    let at = end
    if (b.length - at < 5) return ends
    if (b.readUInt32LE(at) !== 0xfd2fb528) return unavailable('not a zstd frame')
    const descriptor = b[at + 4]!
    if (descriptor & 24) return unavailable('reserved zstd descriptor bits')
    const flag = descriptor >>> 6
    const single = !!(descriptor & 32)
    at += 5 + (single ? 0 : 1) + [0, 1, 2, 4][descriptor & 3]! + (flag ? 1 << flag : single ? 1 : 0)
    if (at > b.length) return ends
    for (;;) {
      if (b.length - at < 3) return ends
      const block = b.readUIntLE(at, 3); at += 3
      const type = (block >>> 1) & 3
      if (type === 3) return unavailable('reserved zstd block type')
      at += type === 1 ? 1 : block >>> 3
      if (at > b.length) return ends
      if (block & 1) break
    }
    if (descriptor & 4) at += 4
    if (at > b.length) return ends
    end = at
    ends.push(end)
  }
  return ends
}

/**
 * The decoded bytes of a bound log, for DshLogDecoder.feed: a plain log as it is, a compressed one decompressed from
 * its complete frames. Refuses a file replaced since the binding (another dev:ino), a log over the 16 MiB transcript
 * window (compressed or decompressed), and a corrupt frame. Read-only (O_RDONLY, O_NOFOLLOW).
 */
export async function readDshLog(binding: DshTranscript, limit = TRANSCRIPT_WINDOW_BYTES): Promise<Buffer> {
  const authorized = await authorizeDshTranscript(binding.path, binding.root)
  if (authorized === null || authorized.path !== binding.path || authorized.identity !== binding.identity) return unavailable('log replaced or gone')
  const file = await open(binding.path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0)).catch(() => unavailable('log unreadable'))
  try {
    const st = await file.stat({ bigint: true })
    if (`${st.dev}:${st.ino}` !== binding.identity) return unavailable('log replaced')
    const size = Number(st.size)
    if (size > limit) return unavailable('log over the transcript window')
    const bytes = Buffer.alloc(size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) return unavailable('log shrank while read')
      offset += bytesRead
    }
    if (!binding.path.endsWith('.zstd')) return bytes
    // node:zlib decodes only the first frame of a concatenation (measured on Node 24.18): decode each frame
    const parts: Buffer[] = []
    let total = 0
    let from = 0
    for (const end of dshFrameEnds(bytes)) {
      let part: Buffer
      try { part = zstdDecompressSync(bytes.subarray(from, end), { maxOutputLength: limit }) }
      catch { return unavailable('log over the transcript window or corrupt') }
      total += part.length
      if (total > limit) return unavailable('log over the transcript window')
      parts.push(part)
      from = end
    }
    return Buffer.concat(parts)
  } finally { await file.close() }
}
