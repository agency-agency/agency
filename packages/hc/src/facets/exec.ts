import type { MachineExecParams } from '@factory-floor/hc-client'
import type { HcCaller } from '../adapter.ts'
import { hcError } from '../port.ts'
import { type FacetOptions, facetCall } from './call.ts'

export const MAX_EXEC_TIMEOUT_S = 600
export const MAX_EXEC_INPUT_BYTES = 8 * 1024 * 1024

export interface HcExecRequest {
  argv?: readonly string[]
  line?: string
  cwd?: string
  env?: Record<string, string>
  input?: Uint8Array
  on?: string
  timeoutS?: number
}

export interface HcExecResult {
  code: number | null
  signal: number | null
  stdout: Uint8Array
  stderr: Uint8Array
  ms: number
  timedOut: boolean
  truncated: boolean
}

export type HcExec = (req: HcExecRequest) => Promise<HcExecResult>

/** Named typed helper for `machine.exec` with local parameter validation and base64 stdin/stdout/stderr codec. */
export function createHcExec(connection: HcCaller, options?: FacetOptions): HcExec {
  const call = facetCall(connection, options)

  return async function exec(req: HcExecRequest): Promise<HcExecResult> {
    if ((req.argv !== undefined) === (req.line !== undefined)) {
      throw hcError('invalid_params', 'machine.exec requires exactly one of argv or line', { method: 'machine.exec' })
    }
    if (req.argv !== undefined && req.argv.length === 0) {
      throw hcError('invalid_params', 'machine.exec argv must not be empty', { method: 'machine.exec' })
    }
    if (req.timeoutS !== undefined && (!Number.isFinite(req.timeoutS) || req.timeoutS < 0 || req.timeoutS > MAX_EXEC_TIMEOUT_S)) {
      throw hcError('invalid_params', `machine.exec timeoutS must be between 0 and ${MAX_EXEC_TIMEOUT_S}`, { method: 'machine.exec' })
    }
    if (req.input !== undefined && req.input.byteLength > MAX_EXEC_INPUT_BYTES) {
      throw hcError('invalid_params', `machine.exec input exceeds ${MAX_EXEC_INPUT_BYTES} bytes`, { method: 'machine.exec' })
    }

    const params: MachineExecParams = {
      ...(req.argv !== undefined ? { argv: [...req.argv] } : {}),
      ...(req.line !== undefined ? { line: req.line } : {}),
      ...(req.cwd !== undefined ? { cwd: req.cwd } : {}),
      ...(req.env !== undefined ? { env: req.env } : {}),
      ...(req.input !== undefined
        ? { input: Buffer.from(req.input.buffer, req.input.byteOffset, req.input.byteLength).toString('base64') }
        : {}),
      ...(req.on !== undefined ? { on: req.on } : {}),
      ...(req.timeoutS !== undefined ? { timeout: req.timeoutS } : {}),
    }

    const result = await call('machine.exec', params)
    return {
      code: result.code ?? null,
      signal: result.signal ?? null,
      stdout: new Uint8Array(Buffer.from(result.stdout, 'base64')),
      stderr: new Uint8Array(Buffer.from(result.stderr, 'base64')),
      ms: result.ms,
      timedOut: result.timed_out,
      truncated: result.truncated,
    }
  }
}
