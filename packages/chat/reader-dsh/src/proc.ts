// Derived from devswha/ovis@741a7f1d (MIT), server/foreground-job.ts
// Changed: Linux only, without the darwin branch; it also carries processStartTicks (Ovis server/omp-process.ts),
// processAlive (Ovis server/process-start.ts) and plain /proc readers for argv, environ and descriptors.
// Read-only procfs probes for the readers. Nothing here writes, signals or spawns.
import { readFileSync } from 'node:fs'
import { readdir, readFile, readlink } from 'node:fs/promises'

export interface JobProcess { pid: number; name: string; argv: string[] }

/**
 * A process's start time in clock ticks after boot, /proc/<pid>/stat field 22. stat takes no mm
 * lock, so it answers even while cmdline or environ would block. null once the process is gone.
 */
export function processStartTicks(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    return start && /^\d+$/.test(start) ? start : null
  } catch { return null }
}

/**
 * When a process started, in ms since the epoch: /proc/stat's `btime` plus the start's USER_HZ ticks after boot (Ovis
 * process-start.ts linuxBirth; USER_HZ is 100 on Linux). null where it cannot be read.
 */
export function processStartedAt(pid: number): number | null {
  try {
    const ticks = Number(processStartTicks(pid))
    const boot = Number(readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)$/m)?.[1])
    return processStartTicks(pid) !== null && Number.isFinite(ticks) && Number.isFinite(boot) ? boot * 1000 + ticks * 10 : null
  } catch { return null }
}

/** Whether `pid` names a running process: signal 0 checks without sending anything, and a refusal means it runs. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** /proc/<pid>/environ as `NAME=value` words, or null when it cannot be read (gone, another user's). */
export async function processEnviron(pid: number): Promise<string[] | null> {
  try {
    const words = (await readFile(`/proc/${pid}/environ`, 'utf8')).split('\0')
    if (words.at(-1) === '') words.pop()
    return words
  } catch { return null }
}

/** /proc/<pid>/cmdline as argv, or null. */
export async function processArgv(pid: number): Promise<string[] | null> {
  try {
    const argv = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0')
    if (argv.at(-1) === '') argv.pop()
    return argv
  } catch { return null }
}

/** The link targets of a process's open descriptors (at most `max`), skipping any that close while read. */
export async function processDescriptors(pid: number, max = 4096): Promise<{ fd: string; target: string }[] | null> {
  let names: string[]
  try { names = await readdir(`/proc/${pid}/fd`) } catch { return null }
  if (names.length > max) return null
  const out: { fd: string; target: string }[] = []
  for (const fd of names) {
    const target = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')
    if (target) out.push({ fd, target })
  }
  return out
}

/**
 * past this many processes found, the Linux lookup goes no level deeper, but it ends the level it is
 * on, however wide: a terminal's foreground job, not a whole PC
 */
const JOB_MAX = 256

/** A Linux process's parent, group and command name from /proc/<pid>/stat; the name may hold spaces and parentheses. */
async function linuxStat(pid: number): Promise<{ parent: number; group: number; name: string }> {
  const text = await readFile(`/proc/${pid}/stat`, 'utf8')
  const close = text.lastIndexOf(') ')
  const fields = text.slice(close + 2).split(' ')
  return { name: text.slice(text.indexOf('(') + 1, close), parent: Number(fields[1]), group: Number(fields[2]) }
}

/** The children of every thread of a Linux process (/proc/<pid>/task/<tid>/children). */
async function linuxThreadChildren(pid: number): Promise<number[]> {
  const tasks = await readdir(`/proc/${pid}/task`)
  const lists = await Promise.all(tasks.map((task) => readFile(`/proc/${pid}/task/${task}/children`, 'utf8')))
  return lists.flatMap((list) => list.split(' ').filter((word) => word !== '').map(Number))
}

/**
 * A thread that ended while it was read hands its children to another thread, maybe one read already:
 * the whole process is read once more, never only the threads that answered, or a child is lost.
 */
async function linuxChildren(pid: number): Promise<number[]> {
  return linuxThreadChildren(pid).catch(() => linuxThreadChildren(pid))
}

/**
 * The processes below `pid` in its foreground job (same process group), nearest first; null when they cannot be
 * read (`pid` gone, not Linux), which is no proof that none runs there. hc's `foreground` names only the job's first
 * process, so a launcher that runs the agent as its child hides it; the kernel answers the rest. With
 * `{ sameGroup: false }` every descendant counts: codex 0.169.0's TUI starts its rollout writer, a managed
 * `codex app-server` daemon, in a process group of its own (measured 26 Nov, C3).
 */
export async function jobProcessesBelow(pid: number, opts: { sameGroup?: boolean } = {}): Promise<JobProcess[] | null> {
  const sameGroup = opts.sameGroup ?? true
  if (!Number.isSafeInteger(pid) || pid <= 0 || process.platform !== 'linux') return null
  try {
    const { group } = await linuxStat(pid)
    const found: JobProcess[] = []
    const seen = new Set<number>([pid])
    let level = [pid]
    while (level.length > 0 && found.length < JOB_MAX) {
      const next: number[] = []
      for (const parent of level) {
        for (const child of await linuxChildren(parent).catch(() => [])) {
          if (seen.has(child)) continue
          seen.add(child)
          const stat = await linuxStat(child).catch(() => null)
          if (stat === null || (sameGroup && stat.group !== group)) continue
          const argv = (await processArgv(child)) ?? []
          found.push({ pid: child, name: stat.name, argv })
          next.push(child)
        }
      }
      level = next
    }
    return found
  } catch { return null }
}
