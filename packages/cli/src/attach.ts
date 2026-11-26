// `agency attach <worker>`: the one verb that runs hc. It finds the worker's terminal through the floor's `ps`, then runs
// `herdr-core attach <address>` (`--observe` with `--read-only`) in the foreground on this terminal. It changes nothing
// in hc: the floor's bindings stay as they are, and detaching (Ctrl+\) leaves the worker running.
//
// hc's `attach` starts a core when none answers, and a core hands its environment to every terminal it opens. So hc runs
// with a cleaned environment: only what it needs to find the same core (the rule of ~/.local/bin/hc-station).
import { constants } from 'node:os'
import { ControlError, type Env } from '@factory-floor/control'
import type { CliIo } from './cli.ts'

/** What `hc attach` keeps of the environment: enough to find the same core and draw on this terminal, no tokens. */
export const ATTACH_KEEP = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'XDG_RUNTIME_DIR',
  'XDG_STATE_HOME', 'XDG_CONFIG_HOME', 'HC_SESSION', 'HC_SOCKET'] as const

/** The hc binary: `$HC_BIN`, else `herdr-core` from PATH. */
export function hcBin(env: Env): string {
  const bin = env.HC_BIN
  return bin === undefined || bin === '' ? 'herdr-core' : bin
}

export function attachEnv(env: Env): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const name of ATTACH_KEEP) {
    const value = env[name]
    if (value !== undefined) kept[name] = value
  }
  return kept
}

/** One row of the floor's `ps`, as far as attach reads it. */
export interface PsRow { worker: string; address: string; core: string; state: string; hc: { state: string } | null }

/** The live worker `name` (a worker name or its terminal id) among `rows`. */
export function attachTarget(rows: readonly PsRow[], name: string): PsRow {
  const row = rows.find(item => item.worker === name) ?? rows.find(item => item.address === name)
  if (!row) throw new ControlError('not_found', `no worker ${name} on this floor`, { hint: 'agency ps lists them' })
  if (!row.hc) {
    throw new ControlError('not_found', `worker ${row.worker}'s terminal ${row.address} is not on the core the floor follows`,
      { hint: 'agency status shows whether hc is connected' })
  }
  if (row.hc.state !== 'live') throw new ControlError('conflict', `worker ${row.worker} has finished (${row.hc.state})`)
  return row
}

/**
 * Runs hc's attach on `row` in the foreground.
 * @returns hc's exit code (128 + the signal number when a signal ended it).
 */
export function attach(io: CliIo, row: PsRow, readOnly: boolean): number {
  const bin = hcBin(io.env)
  const result = io.run(bin, ['attach', row.address, ...readOnly ? ['--observe'] : []], attachEnv(io.env))
  if (result.error) {
    if (result.error.code === 'ENOENT') throw new ControlError('unavailable', `no hc binary ${bin}`, { hint: 'set HC_BIN to the fleet herdr-core' })
    throw new ControlError('internal', `cannot run ${bin}: ${result.error.message}`)
  }
  if (result.signal) return 128 + (constants.signals[result.signal] ?? 0)
  return result.status ?? 1
}
