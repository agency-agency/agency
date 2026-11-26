// Derived from devswha/ovis@741a7f1d (MIT), server/foreground-job.ts
// Changed: Linux /proc only (the macOS sysctl path left out); a `sameGroup` option (X1, from chat's reader-dsh copy):
// with `false` every descendant counts, as Codex's rollout writer needs.
/**
 * The processes of a terminal's foreground job below the one herdr-core names. hc's `foreground`
 * is only the job's first process, so a launcher that runs Claude as its child, or a shell script,
 * hides the agent. The kernel answers the rest from /proc, in this thread, starting no process.
 * Only processes below `pid` and in its process group count: what the terminal's keyboard reaches.
 */
import { readdir, readFile } from 'node:fs/promises'

export interface JobProcess { pid: number; name: string; argv: string[] }

/**
 * past this many processes found, the lookup goes no level deeper, but it ends the level it is
 * on, however wide: a terminal's foreground job, not a whole machine
 */
const JOB_MAX = 256

/** A process's parent, group and command name from /proc/<pid>/stat; the name may hold spaces and parentheses. */
async function linuxStat(pid: number): Promise<{ parent: number; group: number; name: string }> {
  const text = await readFile(`/proc/${pid}/stat`, 'utf8')
  const close = text.lastIndexOf(') ')
  const fields = text.slice(close + 2).split(' ')
  return { name: text.slice(text.indexOf('(') + 1, close), parent: Number(fields[1]), group: Number(fields[2]) }
}

/** The children of every thread of a process (/proc/<pid>/task/<tid>/children). */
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

async function linuxBelow(pid: number, sameGroup: boolean): Promise<JobProcess[]> {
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
        const argv = (await readFile(`/proc/${child}/cmdline`, 'utf8').catch(() => '')).split('\0')
        if (argv.at(-1) === '') argv.pop()
        found.push({ pid: child, name: stat.name, argv })
        next.push(child)
      }
    }
    level = next
  }
  return found
}

export interface JobProcessesOptions {
  /**
   * Only processes in `pid`'s process group (default true): what the terminal's keyboard reaches. With false every
   * descendant counts: codex 0.169.0's TUI starts its rollout writer, a managed `codex app-server` daemon, in a
   * process group of its own (measured 26 Nov, C3).
   */
  sameGroup?: boolean
  /** default `process.platform`; anything but linux answers null */
  platform?: string
}

/**
 * The processes below `pid` in its foreground job, nearest first; null when they cannot be read
 * (`pid` gone, not Linux), which is no proof that none runs there.
 */
export async function jobProcessesBelow(pid: number, options: JobProcessesOptions = {}): Promise<JobProcess[] | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || (options.platform ?? process.platform) !== 'linux') return null
  try {
    return await linuxBelow(pid, options.sameGroup ?? true)
  } catch {
    // the process ended, or its /proc entry is not ours to read
  }
  return null
}
