// SHIM proof, not a product file: a raw client. Plain node:net and JSON lines, no agency code.
import { createConnection } from 'node:net'

const path = process.argv[2]
const socket = createConnection(path)
let buffer = ''
const frames = []
socket.on('data', (chunk) => {
  buffer += chunk
  let i
  while ((i = buffer.indexOf('\n')) >= 0) { frames.push(JSON.parse(buffer.slice(0, i))); buffer = buffer.slice(i + 1) }
})
const send = (id, method, params) => socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
const waitFor = async (id) => {
  for (let tries = 0; tries < 400; tries++) {
    const frame = frames.find(f => f.id === id)
    if (frame) return frame
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`no reply to ${id}`)
}
await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
console.log('connected', path)
send(1, 'prove.echo', { text: 'hello' })
console.log('echo      ->', JSON.stringify(await waitFor(1)))
send(2, 'prove.nope', {})
console.log('unknown   ->', JSON.stringify(await waitFor(2)))
send(3, 'prove.count', {})
const reply = await waitFor(3)
console.log('stream    ->', JSON.stringify(frames.filter(f => f.method === 'prove.count')), 'then', JSON.stringify(reply))
const before = frames.length
await new Promise(resolve => setTimeout(resolve, 100))
console.log('after the reply, frames received:', frames.length - before)
socket.end()
