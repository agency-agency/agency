import type { HcCaller } from '../adapter.ts'
import { hcError } from '../port.ts'
import { type FacetOptions, facetCall } from './call.ts'

export const MAX_FILE_WRITE_BYTES = 8 * 1024 * 1024

export interface HcFileReadOptions {
  cwd?: string
  offset?: number
  limit?: number
  on?: string
}

export interface HcFileReadResult {
  text: string
  first: number
  last: number
  lines: number
}

export interface HcFileWriteOptions {
  cwd?: string
  on?: string
}

export interface HcFileResult {
  bytes: number
  path: string
}

export interface HcFileEdit {
  old: string
  new: string
}

export interface HcFileEditOptions {
  cwd?: string
  on?: string
}

export interface HcFiles {
  read(path: string, options?: HcFileReadOptions): Promise<HcFileReadResult>
  write(path: string, data: Uint8Array | string, options?: HcFileWriteOptions): Promise<HcFileResult>
  edit(path: string, edits: readonly HcFileEdit[], options?: HcFileEditOptions): Promise<HcFileResult>
}

function targetOptions(opts: { cwd?: string; on?: string }): { cwd?: string; on?: string } {
  return {
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(opts.on !== undefined ? { on: opts.on } : {}),
  }
}

/** Named typed methods for herdr-core `file.read`, `file.write`, and `file.edit`. */
export function createHcFiles(connection: HcCaller, options?: FacetOptions): HcFiles {
  const call = facetCall(connection, options)

  return {
    async read(path, opts = {}) {
      const result = await call('file.read', {
        path,
        ...targetOptions(opts),
        ...(opts.offset !== undefined ? { offset: opts.offset } : {}),
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
      })
      return { text: result.text, first: result.first, last: result.last, lines: result.lines }
    },

    async write(path, data, opts = {}) {
      const raw = typeof data === 'string'
        ? Buffer.from(data, 'utf8')
        : Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      if (raw.byteLength > MAX_FILE_WRITE_BYTES) {
        throw hcError('invalid_params', `file.write payload of ${raw.byteLength} bytes exceeds ${MAX_FILE_WRITE_BYTES}-byte limit`, {
          method: 'file.write',
        })
      }
      const result = await call('file.write', {
        path,
        data: raw.toString('base64'),
        ...targetOptions(opts),
      })
      return { bytes: result.bytes, path: result.path }
    },

    async edit(path, edits, opts = {}) {
      if (edits.length === 0) {
        throw hcError('invalid_params', 'edits must not be empty', { method: 'file.edit' })
      }
      const result = await call('file.edit', {
        path,
        edits: edits.map((e) => ({ old: e.old, new: e.new })),
        ...targetOptions(opts),
      })
      return { bytes: result.bytes, path: result.path }
    },
  }
}
