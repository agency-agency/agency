// A scripted hc core for LineHc's specs: a unix-socket server in a temp dir that speaks plain line JSON-RPC. It
// answers `hello` itself (generation 1, unframed) and hands every other request to the test's script.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

export type Message = { jsonrpc?: string; id?: number; method?: string; params?: Record<string, unknown> }

export interface ScriptedConn {
  socket: net.Socket
  /** Requests received on this connection, hello included. */
  got: Message[]
  reply(id: number | undefined, result: unknown): void
  fail(id: number | undefined, kind: string, message?: string, hint?: string): void
  notify(method: string, params: unknown): void
  raw(text: string): void
  destroy(): void
}

export type Script = (message: Message, conn: ScriptedConn) => void

export interface ScriptedCore {
  dir: string
  path: string
  /** Every request received, in order, hello included. */
  requests: Message[]
  conns: ScriptedConn[]
  /** Close every connection and the listener, then listen again on the same path (a core that restarted). */
  restart(): Promise<void>
  /** Stop listening and remove the socket (no core). */
  stop(): Promise<void>
  close(): Promise<void>
}

export async function scriptedCore(script: Script, options: { hello?: (message: Message, conn: ScriptedConn) => void } = {}): Promise<ScriptedCore> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-hc-spec-'))
  const sock = path.join(dir, 'core.sock')
  const requests: Message[] = []
  const conns: ScriptedConn[] = []
  let server: net.Server

  const onConnection = (socket: net.Socket) => {
    let buf = ''
    const conn: ScriptedConn = {
      socket,
      got: [],
      reply: (id, result) => socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`),
      fail: (id, kind, message = kind, hint) =>
        socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message, data: { kind, ...(hint ? { hint } : {}) } } })}\n`),
      notify: (method, params) => socket.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`),
      raw: (text) => socket.write(text),
      destroy: () => socket.destroy(),
    }
    conns.push(conn)
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', (chunk: string) => {
      buf += chunk
      let at: number
      while ((at = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, at)
        buf = buf.slice(at + 1)
        if (!line.trim()) continue
        const message = JSON.parse(line) as Message
        requests.push(message)
        conn.got.push(message)
        if (message.method === 'hello') {
          if (options.hello) options.hello(message, conn)
          else conn.reply(message.id, { generation: 1, version: '0.1.22', framed: false, core: { id: 'c1', name: 'spec' }, methods: [], features: [] })
        } else script(message, conn)
      }
    })
  }

  const listen = () =>
    new Promise<void>((resolve, reject) => {
      fs.rmSync(sock, { force: true })
      server = net.createServer(onConnection)
      server.once('error', reject)
      server.listen(sock, () => resolve())
    })
  const shut = () =>
    new Promise<void>((resolve) => {
      for (const conn of conns) conn.socket.destroy()
      server.close(() => resolve())
      fs.rmSync(sock, { force: true })
    })

  await listen()
  return {
    dir,
    path: sock,
    requests,
    conns,
    restart: async () => {
      await shut()
      await listen()
    },
    stop: shut,
    close: async () => {
      await shut()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Poll until `check` holds (vitest's own timeout bounds the test). */
export async function until(check: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('until: condition not met in time')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
