// Derived from devswha/ovis@741a7f1d (MIT), server/omp-process.ts
// Changed: processStartTicks (omp-process.ts), with processStartedAt and processAlive from Ovis server/process-start.ts,
// Linux only, plus plain /proc readers for argv, environ and descriptors. The job lookup (Ovis server/foreground-job.ts)
// is @factory-floor/hc-client's, with its `sameGroup` option (X1, orchestrator resolution 14): import it from there.
// Moved here from reader-dsh (T7b) so the Codex reader needs no other reader: one procfs utility, in the shared model.
// Read-only procfs probes for the readers. Nothing here writes, signals or spawns.
import { readFileSync } from 'node:fs'
import { readdir, readFile, readlink } from 'node:fs/promises'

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
