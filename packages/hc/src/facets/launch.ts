import type { Display, InitialSize, Terminal } from '@factory-floor/hc-client'
import type { HcCaller } from '../adapter.ts'
import { terminalOf } from '../records.ts'
import { type HcTerminal, hcError } from '../port.ts'
import { type FacetOptions, facetCall } from './call.ts'
import { type HcWaitFull, waitFullOf } from './wait.ts'

export interface HcLaunchRequest {
  argv?: readonly string[]
  line?: string
  cwd?: string
  env?: Record<string, string>
  labels?: Record<string, string>
  name?: string
  parent?: string
  size?: InitialSize
  display?: Display
  keep?: boolean
  rm?: boolean
  outlive_parent?: boolean
  no_parent?: boolean
  no_notify?: boolean
  wait?: boolean
  timeout?: number
  on?: string
}

export interface HcLaunchResult {
  terminal: HcTerminal
  output?: string
  /** hc's wait with `wait: true`, whole: `children` and `from` kept (facets/wait.ts). */
  wait?: HcWaitFull
}

export type HcLaunch = (req: HcLaunchRequest) => Promise<HcLaunchResult>

const NAME_RE = /^[a-z0-9._-]{1,32}$/

/** Create a launch function exposing the full `terminal.run` parameter and result surface. */
export function createHcLaunch(connection: HcCaller, options?: FacetOptions): HcLaunch {
  const call = facetCall(connection, options)

  return async function launch(req: HcLaunchRequest): Promise<HcLaunchResult> {
    if (req.argv !== undefined && req.line !== undefined) {
      throw hcError('invalid_params', 'argv and line cannot both be set', { method: 'terminal.run' })
    }
    if (req.argv !== undefined && req.argv.length === 0) {
      throw hcError('invalid_params', 'argv cannot be empty; omit both argv and line to start the shell', { method: 'terminal.run' })
    }
    if (req.name !== undefined && !NAME_RE.test(req.name)) {
      throw hcError('invalid_params', 'name must be 1-32 characters of [a-z0-9._-]', { method: 'terminal.run' })
    }

    const result = await call('terminal.run', {
      ...(options?.caller !== undefined ? { caller: options.caller } : {}),
      ...(req.argv !== undefined ? { argv: [...req.argv] } : {}),
      ...(req.line !== undefined ? { line: req.line } : {}),
      ...(req.cwd !== undefined ? { cwd: req.cwd } : {}),
      ...(req.env !== undefined ? { env: req.env } : {}),
      ...(req.labels !== undefined ? { labels: req.labels } : {}),
      ...(req.name !== undefined ? { name: req.name } : {}),
      ...(req.parent !== undefined ? { parent: req.parent } : {}),
      ...(req.size !== undefined ? { size: req.size } : {}),
      ...(req.display !== undefined ? { display: req.display } : {}),
      ...(req.keep !== undefined ? { keep: req.keep } : {}),
      ...(req.rm !== undefined ? { rm: req.rm } : {}),
      ...(req.outlive_parent !== undefined ? { outlive_parent: req.outlive_parent } : {}),
      ...(req.no_parent !== undefined ? { no_parent: req.no_parent } : {}),
      ...(req.no_notify !== undefined ? { no_notify: req.no_notify } : {}),
      ...(req.wait !== undefined ? { wait: req.wait } : {}),
      ...(req.timeout !== undefined ? { timeout: req.timeout } : {}),
      ...(req.on !== undefined ? { on: req.on } : {}),
    })

    return {
      terminal: terminalOf(result as unknown as Terminal),
      ...(result.output != null ? { output: result.output } : {}),
      ...(result.wait != null ? { wait: waitFullOf(result.wait) } : {}),
    }
  }
}
