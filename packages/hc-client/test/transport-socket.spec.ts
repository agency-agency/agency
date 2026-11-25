// The default transport against a unix socket in a temp dir (not under /run/user): a missing socket and a
// socket nobody listens on are `no_core` and start nothing; a listening fake core answers a framed call.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { connectHc } from '../src/connect.ts'
import { encodeFrame, FRAME_DATA, makeFrameReader } from '../src/connection.ts'
import { HELLO_RESULT } from './fake-core.ts'

const dir = () => mkdtempSync(join(tmpdir(), 'ff-hcsock-'))

describe('socket transport', () => {
  it('a missing socket file is no_core', async () => {
    const hc = connectHc({ socket: join(dir(), 'none.sock') })
    await expect(hc.call('server.status')).rejects.toMatchObject({ kind: 'no_core', uncertain: false })
  })

  it('a socket file nobody listens on is no_core', async () => {
    const path = join(dir(), 'stale.sock')
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(path, resolve))
    // closing a listener unlinks its file: put a plain file there, as a core that died leaves one
    await new Promise<void>((resolve) => server.close(() => resolve()))
    writeFileSync(path, '')
    const hc = connectHc({ socket: path })
    await expect(hc.hello()).rejects.toMatchObject({ kind: expect.stringMatching(/^(no_core|closed)$/) })
  })

  it('speaks hello and a framed call to a listening core', async () => {
    const path = join(dir(), 'hc.sock')
    const server = createServer((socket: Socket) => {
      let framed = false
      const read = makeFrameReader((frame) => {
        const request = JSON.parse(new TextDecoder().decode(frame.payload)) as { id: number; method: string }
        socket.write(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { echoed: request.method } })))
      }, () => {})
      socket.on('data', (chunk: Buffer) => {
        if (framed) return read(new Uint8Array(chunk))
        const at = chunk.indexOf(0x0a)
        framed = true
        socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: 0, result: HELLO_RESULT })}\n`)
        if (at + 1 < chunk.length) read(new Uint8Array(chunk.subarray(at + 1)))
      })
    })
    await new Promise<void>((resolve) => server.listen(path, resolve))
    const hc = connectHc({ socket: path })
    expect((await hc.hello()).version).toBe('0.1.22')
    expect(await hc.call('server.status')).toEqual({ echoed: 'server.status' })
    hc.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
})
