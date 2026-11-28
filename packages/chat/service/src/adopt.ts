// adopt (plan P3 C13): bind a worker the floor did not launch to its transcript. A person opens a terminal (Mod+Enter
// on a workstation) and types `claude` there: no --session-id, no private --settings, no floor.chat.* labels. What is left is
// hc's `foreground`, and that names only the FIRST process of the terminal's foreground job: under `sh -c`, a launcher
// script or npx, the agent is a process below it. So adopt asks, in this order:
//   1. each reader that takes the worker as hc shows it (7501 app, foreground argv, launch argv), with hc's own pid;
//   2. then the job's processes below that pid (hc-client's jobProcessesBelow: /proc, same process group, nearest
//      first), each reader that takes one of them, with that process's pid.
// The first reader whose locate() finds a transcript wins. Read-only: /proc and the harness's own files. The service
// writes the floor.chat.* labels afterwards (labelsToWrite), so every later reader of the core, and this service after
// a restart, finds the binding from the labels.
import { CHAT_LABELS } from '@factory-floor/chat-model/labels'
import type { HarnessId, HarnessReader, TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'
import { jobProcessesBelow, processAgent, type JobProcess } from '@factory-floor/hc-client'

export interface AdoptOptions {
  /** The processes of the foreground job below a pid, nearest first; null when they cannot be read (hc-client's). */
  jobs?: (pid: number) => Promise<readonly JobProcess[] | null>
  /** At most this many processes below the foreground are asked to locate (16): a job, not a machine. */
  maxProcesses?: number
}

export interface AdoptInput {
  readers: readonly HarnessReader[]
  /** The worker as hc shows it: hc's foreground pid and argv (else the launcher's), its cwd, 7501 app and labels. */
  probe: WorkerProbe
  /** The argv the terminal was started with; a reader may know it when the foreground does not say. */
  launchArgv?: readonly string[]
  /** The harness the floor.chat.harness label names: then only that reader is asked. */
  harness?: HarnessId
}

export interface Adopted {
  reader: HarnessReader
  ref: TranscriptRef
  /** The pid the transcript was found for. */
  pid?: number
  /** hc's own foreground process, or one below it in the job. */
  via: 'foreground' | 'job'
}

const MAX_PROCESSES = 16

/** The readers that take a worker: the labelled one only, else each whose detect() takes it or its launch argv, or
 * whose harness the program is (hc-client's processAgent sees through node, bun and python). */
export function readersFor(
  readers: readonly HarnessReader[],
  probe: WorkerProbe,
  launchArgv?: readonly string[],
  harness?: HarnessId,
): HarnessReader[] {
  if (harness !== undefined && harness !== '') {
    const labelled = readers.find((r) => r.harness === harness)
    return labelled ? [labelled] : []
  }
  const program = probe.argv?.length ? processAgent(probe.argv) : null
  const launched = launchArgv?.length ? [...launchArgv] : undefined
  return readers.filter((r) =>
    r.detect(probe) || (launched !== undefined && r.detect({ ...probe, argv: launched })) || (program !== null && program === r.harness))
}

/**
 * Finds a worker's transcript from hc's facts and its foreground job. Never throws: a locate that fails counts as not
 * found. undefined when no reader found one (the agent may not have written its first record yet).
 */
export async function adopt(input: AdoptInput, opts: AdoptOptions = {}): Promise<Adopted | undefined> {
  const { readers, probe } = input
  const direct = readersFor(readers, probe, input.launchArgv, input.harness)
  for (const reader of direct) {
    const ref = await locate(reader, probe)
    if (ref) return { reader, ref, ...(probe.pid !== undefined ? { pid: probe.pid } : {}), via: 'foreground' }
  }
  if (probe.pid === undefined) return undefined
  let below: readonly JobProcess[] | null
  try {
    below = await (opts.jobs ?? jobProcessesBelow)(probe.pid)
  } catch {
    below = null
  }
  const max = opts.maxProcesses ?? MAX_PROCESSES
  let asked = 0
  for (const proc of below ?? []) {
    if (asked >= max) break
    if (proc.pid === probe.pid) continue
    const candidate: WorkerProbe = { ...probe, pid: proc.pid, argv: proc.argv.length > 0 ? [...proc.argv] : [proc.name] }
    // the labelled harness, else whoever takes this process (the 7501 app still counts: it is this job's agent)
    const takers = input.harness ? direct : readersFor(readers, candidate)
    if (takers.length === 0) continue
    asked += 1
    for (const reader of takers) {
      const ref = await locate(reader, candidate)
      if (ref) return { reader, ref, pid: proc.pid, via: 'job' }
    }
  }
  return undefined
}

async function locate(reader: HarnessReader, probe: WorkerProbe): Promise<TranscriptRef | undefined> {
  try {
    return await reader.locate(probe)
  } catch {
    return undefined
  }
}

/** The floor.chat.* labels a found transcript calls for, or null when the terminal's labels already say them. */
export function labelsToWrite(labels: Readonly<Record<string, string>>, ref: TranscriptRef): Record<string, string> | null {
  const want: Record<string, string> = { [CHAT_LABELS.harness]: ref.harness, [CHAT_LABELS.session]: ref.sessionId }
  if (ref.configDir) want[CHAT_LABELS.config] = ref.configDir
  return Object.entries(want).every(([key, value]) => labels[key] === value) ? null : want
}
