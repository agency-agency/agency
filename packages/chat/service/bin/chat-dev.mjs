#!/usr/bin/env node
// chat-dev: a ChatService behind the /chat page on 127.0.0.1 (plan P3 C7 step 6). Two modes:
//   node packages/chat/service/bin/chat-dev.mjs --file <transcript> --harness claude|codex|dsh [--worker file] [--port 3182]
//     serves one worker (named `file` unless --worker says otherwise), read-only and following; sends answer
//     `refused: unavailable`. Needs no hc, no Cordis, no floor: the plan's minimal end state.
//   node --experimental-transform-types packages/chat/service/bin/chat-dev.mjs --socket <hc socket> [--state-dir <dir>]
//     serves a real hc core's workers through hc-client (connectHc + hcLikeOf, the floor's one hc client). It refuses
//     unless HC_SANDBOX_ROOT is set (a private core's run; hc-client then refuses the user's own core) or a person set
//     FLOOR_ALLOW_LIVE_HC=1. With --state-dir the approval hub runs in <dir>/approvals; that needs the floor's run mode
//     (chat-approvals uses a parameter property, which plain node cannot strip).
// The bind address is always 127.0.0.1. Port 3082 belongs to the live floor and is refused. The client is built first
// when dist/client has no manifest.
import { existsSync, realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const RESERVED_PORT = 3082
const HOST = '127.0.0.1'
const USAGE = `usage: chat-dev --file <transcript> --harness claude|codex|dsh [--worker file] [--port 3182]
       chat-dev --socket <hc socket> [--state-dir <dir>] [--port 3182]
  serves /chat on ${HOST}; port ${RESERVED_PORT} is refused`

let values
try {
  ;({ values } = parseArgs({
    options: {
      file: { type: 'string' },
      harness: { type: 'string', default: 'claude' },
      worker: { type: 'string', default: 'file' },
      socket: { type: 'string' },
      'state-dir': { type: 'string' },
      port: { type: 'string', default: '3182' },
      'poll-ms': { type: 'string', default: '500' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }))
} catch (error) {
  console.error(`chat-dev: ${error.message}\n${USAGE}`)
  process.exit(2)
}
if (values.help) {
  console.error(USAGE)
  process.exit(0)
}
if ((values.file === undefined) === (values.socket === undefined)) {
  console.error(`chat-dev: give exactly one of --file and --socket\n${USAGE}`)
  process.exit(2)
}
const port = Number(values.port)
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`chat-dev: bad --port ${values.port}`)
  process.exit(2)
}
if (port === RESERVED_PORT) {
  console.error(`chat-dev: port ${RESERVED_PORT} is the live floor's; pick another (default 3182)`)
  process.exit(2)
}

const { buildClient } = await import('@factory-floor/chat-web/build')
const { createChatHandler, DEFAULT_ASSETS_DIR } = await import('@factory-floor/chat-web')
if (!existsSync(resolve(DEFAULT_ASSETS_DIR, 'manifest.json'))) {
  console.error('chat-dev: building the client (no dist/client/manifest.json)')
  await buildClient({ quiet: true })
}
const { ChatService, readerOf, defaultReaders } = await import('../src/index.ts')
const pollMs = Number(values['poll-ms']) || 500
const log = (line) => console.error(`chat-dev: ${line}`)

let service
let connection = null
if (values.file !== undefined) {
  const reader = readerOf(values.harness)
  if (!reader) {
    console.error(`chat-dev: no reader for --harness ${values.harness} (claude, codex or dsh)`)
    process.exit(2)
  }
  let path = resolve(values.file)
  try { path = realpathSync(path) } catch { /* a file that does not exist yet is waited for */ }
  const sessionId = basename(path).replace(/\.jsonl?$/, '').replace(/^rollout-.*-([0-9a-f-]{36})$/, '$1')
  service = new ChatService({
    readers: defaultReaders,
    files: [{ worker: values.worker, ref: { harness: reader.harness, path, sessionId }, reader }],
    follow: { pollMs },
    log,
  })
} else {
  const { connectHc, liveCoreRefused } = await import('@factory-floor/hc-client')
  const { hcLikeOf } = await import('../src/hc-like.ts')
  // a dev server reaches a sandboxed core only, unless a person said otherwise: inside the sandbox hc-client's own
  // guard (liveCoreRefused) then refuses the user's default core as well
  if (process.env.FLOOR_ALLOW_LIVE_HC !== '1' && !liveCoreRefused(process.env)) {
    console.error('chat-dev: refusing --socket outside the hc sandbox: run it with a private core under runtime-test (HC_SANDBOX_ROOT), or set FLOOR_ALLOW_LIVE_HC=1 for a live core')
    process.exit(2)
  }
  connection = connectHc({ socket: resolve(values.socket), onEnd: (kind, message) => log(`hc line ended: ${kind}: ${message}`) })
  const hc = hcLikeOf(connection)
  let approvals = null
  if (values['state-dir'] !== undefined) {
    try {
      const { chatApprovals } = await import('../src/approvals.ts')
      approvals = chatApprovals()
    } catch (error) {
      console.error(`chat-dev: the approval hub needs node --experimental-transform-types (${error.code ?? error.message})`)
      process.exit(2)
    }
  }
  service = new ChatService({
    hc,
    readers: defaultReaders,
    approvals,
    ...(values['state-dir'] !== undefined ? { stateDir: resolve(values['state-dir']) } : {}),
    follow: { pollMs },
    log,
  })
}

const handler = createChatHandler(service, { log })
const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  if (path === '/' || path === '') {
    res.writeHead(302, { location: '/chat/' })
    res.end()
    return
  }
  handler(req, res).catch((error) => {
    log(`request failed: ${error?.stack ?? error}`)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})
server.on('error', (error) => {
  console.error(`chat-dev: ${error.message}`)
  process.exit(1)
})
server.listen(port, HOST, () => {
  const addr = server.address()
  const bound = typeof addr === 'object' && addr ? addr.port : port
  console.error(`chat-dev: http://${HOST}:${bound}/chat/  (${values.file !== undefined ? `file worker ${values.worker}` : `hc ${values.socket}`})`)
})

let stopping = false
const stop = () => {
  if (stopping) return
  stopping = true
  server.close()
  server.closeAllConnections()
  void service.close().finally(() => {
    try { connection?.close() } catch { /* already closed */ }
    process.exit(0)
  })
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
