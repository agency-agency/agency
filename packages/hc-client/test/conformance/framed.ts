// Derived from herdrdev/herdr-core@v0.1.22 (Apache-2.0), crates/herdr-core/tests/common/framed.rs
// Changed: TypeScript on node:net with hc-client's own frame codec (encodeFrame, makeFrameReader); the Viewer attaches through HcConnection.open and keeps the raw bytes instead of a ghostty screen.
/**
 * A raw framed-mode client (hello line, then 9-byte frames) for the tests that check the frames
 * themselves, and a viewer that attaches through the floor's own client and types like a person.
 */
import { connect, type Socket } from 'node:net'
import { type Frame, FRAME_DATA, encodeFrame, makeFrameReader } from '../../src/connection.ts'
import type { Session } from './session.ts'

const WAIT_MS = 10_000

export interface Framed {
  socket: Socket
  /** hello's reply line */
  hello: Record<string, unknown>
  /** frames read while waiting for something else */
  stash: Frame[]
  send(channel: number, kind: number, payload: Uint8Array | string): void
  /** the next frame from the wire, or null after `ms` */
  read(ms?: number): Promise<Frame | null>
  /** one call on channel 0; other frames that arrive meanwhile are stashed */
  call(method: string, params?: unknown): Promise<Record<string, unknown>>
  close(): void
}

/** Opens a framed connection to `path`: `hello {framed: true}` as a plain line, then frames both ways. */
export function openFramed(path: string): Promise<Framed> {
  return new Promise((ready, fail) => {
    const socket = connect(path)
    const frames: Frame[] = []
    let wake: (() => void) | null = null
    let ended = false
    let head: Buffer | null = Buffer.alloc(0)
    let nextId = 1
    let answered: ((hello: Record<string, unknown>) => void) | null = null
    const reader = makeFrameReader((frame) => {
      frames.push(frame)
      wake?.()
    }, (reason) => socket.destroy(new Error(reason)))
    socket.on('data', (chunk: Buffer) => {
      if (head === null) return reader(chunk)
      // the hello reply is one line; whatever follows it in the same read is frames already
      head = Buffer.concat([head, chunk])
      const end = head.indexOf(0x0a)
      if (end < 0) return
      const line = head.subarray(0, end).toString('utf8')
      const rest = head.subarray(end + 1)
      head = null
      answered?.(JSON.parse(line) as Record<string, unknown>)
      if (rest.length > 0) reader(rest)
    })
    socket.on('close', () => {
      ended = true
      wake?.()
    })
    socket.once('error', fail)
    const read = async (ms = WAIT_MS): Promise<Frame | null> => {
      const deadline = Date.now() + ms
      while (frames.length === 0) {
        const left = deadline - Date.now()
        if (ended || left <= 0) return null
        await new Promise<void>((woken) => {
          const timer = setTimeout(woken, left)
          wake = () => {
            clearTimeout(timer)
            woken()
          }
        })
        wake = null
      }
      return frames.shift()!
    }
    const stash: Frame[] = []
    const send = (channel: number, kind: number, payload: Uint8Array | string) => void socket.write(encodeFrame(channel, kind, payload))
    answered = (hello) =>
      ready({
        socket,
        hello,
        stash,
        send,
        read,
        call: async (method, params = {}) => {
          const id = nextId++
          send(0, FRAME_DATA, JSON.stringify({ jsonrpc: '2.0', id, method, params }))
          for (;;) {
            const frame = await read()
            if (frame === null) throw new Error(`no reply to ${method}`)
            if (frame.channel === 0 && frame.kind === FRAME_DATA) {
              const reply = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<string, unknown>
              if (reply['id'] === id) return reply
            }
            stash.push(frame)
          }
        },
        close: () => void socket.destroy(),
      })
    socket.once('connect', () => socket.write('{"jsonrpc":"2.0","id":0,"method":"hello","params":{"framed":true}}\n'))
  })
}

/** A person at a viewer: attached through the floor's own client, typing raw bytes, crediting what arrives. */
export interface Viewer {
  channel: number
  /** every byte the stream carried so far (the first paint, then live output) */
  raw(): string
  typed(bytes: string): void
  close(): Promise<void>
}

export async function attachViewer(s: Session, terminal: string, cols: number, rows: number): Promise<Viewer> {
  const hc = s.core.connect()
  s.closeLater(() => hc.close())
  const chunks: Buffer[] = []
  const { channel } = await hc.open('terminal.attach', { terminal, cols, rows }, {
    onData: (payload) => void chunks.push(Buffer.from(payload)),
    onClose: () => {},
  })
  return {
    channel: channel.id,
    raw: () => Buffer.concat(chunks).toString('latin1'),
    typed: (bytes) => channel.write(new TextEncoder().encode(bytes)),
    close: () => channel.close(),
  }
}
