#!/usr/bin/env node
// chat-web-dev: serves /chat over the canned FixtureChatApi on 127.0.0.1 (plan P3 C8). No hc, no agent, no transcript.
//   node packages/chat/web/bin/chat-web-dev.mjs --fixture [--port 3182] [--step-ms 400]
// Builds the client first when dist/client has no manifest. Port 3082 belongs to the live floor and is refused.
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const RESERVED_PORT = 3082
const HOST = '127.0.0.1'

const { values } = parseArgs({
  options: {
    fixture: { type: 'boolean', default: false },
    port: { type: 'string', default: '3182' },
    'step-ms': { type: 'string', default: '400' },
    help: { type: 'boolean', short: 'h', default: false },
  },
})
if (values.help || !values.fixture) {
  console.error('usage: chat-web-dev --fixture [--port 3182] [--step-ms 400]\n  serves the fixture chat on 127.0.0.1; port 3082 is refused')
  process.exit(values.help ? 0 : 2)
}
const port = Number(values.port)
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`chat-web-dev: bad --port ${values.port}`)
  process.exit(2)
}
if (port === RESERVED_PORT) {
  console.error(`chat-web-dev: port ${RESERVED_PORT} is the live floor's; pick another (default 3182)`)
  process.exit(2)
}

const manifest = fileURLToPath(new URL('../dist/client/manifest.json', import.meta.url))
if (!existsSync(manifest)) {
  const { buildClient } = await import('../build.mjs')
  console.error('chat-web-dev: building the client (no dist/client/manifest.json)')
  await buildClient({ quiet: true })
}

const { createChatHandler } = await import('../src/index.ts')
const { FixtureChatApi } = await import('../src/dev/fixture-api.ts')
const api = new FixtureChatApi({ autoplay: true, stepMs: Number(values['step-ms']) || 400 })
const handler = createChatHandler(api)
const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  if (path === '/' || path === '') {
    res.writeHead(302, { location: '/chat/' })
    res.end()
    return
  }
  handler(req, res).catch((err) => {
    console.error('chat-web-dev:', err)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})
server.listen(port, HOST, () => {
  const addr = server.address()
  const bound = typeof addr === 'object' && addr ? addr.port : port
  console.error(`chat-web-dev: http://${HOST}:${bound}/chat/  (workers: ${api.workers().map((w) => w.worker).join(', ')})`)
})
const stop = () => {
  api.close()
  server.close()
  server.closeAllConnections()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
