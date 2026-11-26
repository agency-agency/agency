import { HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { createHcFiles, MAX_FILE_WRITE_BYTES } from '../../src/facets/files.ts'
import { HcNotFound, HcPortError } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

describe('createHcFiles', () => {
  it('reads a file with optional cwd, offset, limit, and on', async () => {
    const { connection, script } = scripted(() => ({
      text: 'line 2\nline 3\n',
      first: 2,
      last: 3,
      lines: 10,
    }))
    const files = createHcFiles(connection)

    const result = await files.read('src/app.ts', { cwd: '/repo', offset: 2, limit: 2, on: 'nas' })

    expect(result).toEqual({ text: 'line 2\nline 3\n', first: 2, last: 3, lines: 10 })
    expect(script.calls).toEqual([
      { method: 'file.read', params: { path: 'src/app.ts', cwd: '/repo', offset: 2, limit: 2, on: 'nas' } },
    ])
  })

  it('writes string data encoded as utf8 base64', async () => {
    const { connection, script } = scripted(() => ({ bytes: 12, path: '/repo/hello.txt' }))
    const files = createHcFiles(connection)

    const result = await files.write('hello.txt', 'hello 世界', { cwd: '/repo', on: 'nas' })

    expect(result).toEqual({ bytes: 12, path: '/repo/hello.txt' })
    expect(script.calls).toEqual([
      {
        method: 'file.write',
        params: {
          path: 'hello.txt',
          data: Buffer.from('hello 世界', 'utf8').toString('base64'),
          cwd: '/repo',
          on: 'nas',
        },
      },
    ])
  })

  it('writes Uint8Array raw bytes as base64 without utf8 re-encoding', async () => {
    const backing = new Uint8Array([0x99, 0x00, 0xff, 0xfe, 0x80, 0x01, 0x77])
    const slice = backing.subarray(1, 6)
    const { connection, script } = scripted(() => ({ bytes: 5, path: '/tmp/raw.bin' }))
    const files = createHcFiles(connection)

    const result = await files.write('/tmp/raw.bin', slice)

    expect(result).toEqual({ bytes: 5, path: '/tmp/raw.bin' })
    expect(script.calls).toEqual([
      {
        method: 'file.write',
        params: {
          path: '/tmp/raw.bin',
          data: Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x01]).toString('base64'),
        },
      },
    ])
  })

  it('refuses writes over 8 MB locally without calling connection.call', async () => {
    const { connection, script } = scripted(() => ({ bytes: 0, path: '/tmp/big.bin' }))
    const files = createHcFiles(connection)
    const oversized = new Uint8Array(MAX_FILE_WRITE_BYTES + 1)

    const err = await files.write('/tmp/big.bin', oversized).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(HcPortError)
    expect(err).toMatchObject({ kind: 'invalid_params', method: 'file.write' })
    expect(script.calls).toEqual([])
  })

  it('edits a file and forwards edits and options', async () => {
    const { connection, script } = scripted(() => ({ bytes: 42, path: '/repo/a.ts' }))
    const files = createHcFiles(connection)

    const result = await files.edit('a.ts', [{ old: 'foo', new: 'bar' }], { cwd: '/repo', on: 'nas' })

    expect(result).toEqual({ bytes: 42, path: '/repo/a.ts' })
    expect(script.calls).toEqual([
      {
        method: 'file.edit',
        params: {
          path: 'a.ts',
          edits: [{ old: 'foo', new: 'bar' }],
          cwd: '/repo',
          on: 'nas',
        },
      },
    ])
  })

  it('refuses empty edits locally as invalid_params without calling connection.call', async () => {
    const { connection, script } = scripted(() => ({ bytes: 0, path: '/repo/a.ts' }))
    const files = createHcFiles(connection)

    const err = await files.edit('a.ts', []).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(HcPortError)
    expect(err).toMatchObject({ kind: 'invalid_params', method: 'file.edit' })
    expect(script.calls).toEqual([])
  })

  it('maps not_text, edit_failed, io, and not_found errors to typed HcPortError', async () => {
    const { connection } = scripted((method, params) => {
      if (method === 'file.read' && params?.['path'] === 'bin') return new HcReplyError('not_text', 'binary file')
      if (method === 'file.edit' && params?.['path'] === 'miss') return new HcReplyError('edit_failed', 'old not found')
      if (method === 'file.write') return new HcReplyError('io', 'disk full')
      return new HcReplyError('not_found', 'missing file')
    })
    const files = createHcFiles(connection)

    const notText = await files.read('bin').catch((e: unknown) => e)
    expect(notText).toBeInstanceOf(HcPortError)
    expect(notText).toMatchObject({ kind: 'not_text', method: 'file.read' })

    const editFailed = await files.edit('miss', [{ old: 'a', new: 'b' }]).catch((e: unknown) => e)
    expect(editFailed).toBeInstanceOf(HcPortError)
    expect(editFailed).toMatchObject({ kind: 'edit_failed', method: 'file.edit' })

    const ioErr = await files.write('out.txt', 'data').catch((e: unknown) => e)
    expect(ioErr).toBeInstanceOf(HcPortError)
    expect(ioErr).toMatchObject({ kind: 'io', method: 'file.write' })

    const notFound = await files.read('gone').catch((e: unknown) => e)
    expect(notFound).toBeInstanceOf(HcNotFound)
    expect(notFound).toMatchObject({ kind: 'not_found', method: 'file.read' })
  })
})
