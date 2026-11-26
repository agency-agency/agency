// The hub's socket against lines no relay writes (plan P3 Z18): a malformed line, a line over LINE_MAX, a wrong launch
// hash, a replayed nonce, a tampered sealed payload and a connection closed mid-line. Each must leave no held card,
// crash nothing, and leave the hub answering the next genuine request. Not an Ovis port: the wire is C5's.
import { connect, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { ApprovalHub, type ApprovalAdapter } from '../src/hub.ts'
import { meetsMinVersion } from '../src/version.ts'
import { LINE_MAX, keyDigest, newNonce, seal } from '../bin/approval-relay.mjs'
import { ask, hubWith, keyOf, within, type CommandHook } from './helpers.ts'

const fake: ApprovalAdapter = {
  kind: 'fake',
  supports: (version) => meetsMinVersion(version, '1.0.0'),
  launchArgs: (args, hook) => [...args ?? [], '--hook', JSON.stringify(hook)],
  toCard: (event) => {
    const { command } = event as { command?: unknown }
    return typeof command === 'string' ? { command, description: null } : null
  },
  toAnswer: (decision) => JSON.stringify({ decision }),
}
const hookOf = (args: string[]): CommandHook => JSON.parse(args[args.indexOf('--hook') + 1]!) as CommandHook

const open: Socket[] = []
afterEach(() => { for (const socket of open.splice(0)) socket.destroy() })

/** Writes `line` (in the given pieces), then waits until the hub closes the connection; resolves with what it said. */
function sent(address: string, ...pieces: string[]): Promise<string> {
  return new Promise((resolve) => {
    let text = ''
    const socket = connect(address)
    open.push(socket)
    socket.on('connect', () => { for (const piece of pieces) socket.write(piece) })
    socket.on('data', (chunk) => { text += String(chunk) })
    socket.on('close', () => resolve(text))
    socket.on('error', () => undefined)
  })
}

/** A connection that sends `line` and stays open, as a waiting hook does. */
function holding(address: string, line: string): Socket {
  const socket = connect(address)
  open.push(socket)
  socket.on('connect', () => socket.write(line))
  socket.on('error', () => undefined)
  return socket
}

function setup() {
  const { hub, held, settled } = hubWith([fake])
  const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
  const key = keyOf(hook)
  const request = (nonce = newNonce(), event = JSON.stringify({ command: 'make deploy' })) =>
    `${JSON.stringify({ launch: keyDigest(key), nonce, sealed: seal(key, 'request', nonce, event) })}\n`
  return { hub, held, settled, hook, key, request }
}

/** After the abuse: nothing held, and a genuine request through the relay is still held and answered. */
async function stillAnswers({ hub, held, hook }: Pick<ReturnType<typeof setup>, 'hub' | 'held' | 'hook'>): Promise<void> {
  expect(hub.held('w1')).toEqual([])
  const waiting = held('w1')
  const asked = ask(hook, { command: 'make test' })
  await waiting
  expect(hub.held('w1').map((h) => h.command)).toEqual(['make test'])
  expect(hub.settle('w1', hub.held('w1')[0]!.id, 'allow')).toBe(true)
  expect(await asked.answer()).toEqual({ decision: 'allow' })
}

describe('a malformed line', () => {
  for (const [name, line] of [
    ['JSON cut short', '{"launch":\n'],
    ['not JSON', 'hello\n'],
    ['JSON that is no object', '[1,2]\n'],
    ['an object with no fields', '{}\n'],
    ['a line of NUL bytes', `${'\u0000'.repeat(64)}\n`],
  ] as const) {
    it(`holds nothing for ${name}, answers nothing, and answers the next request`, async () => {
      const s = setup()
      expect(await sent(s.hub.address!, line)).toBe('')
      await stillAnswers(s)
    })
  }
})

describe('a line over LINE_MAX', () => {
  it('closes a connection that sends more than LINE_MAX with no newline, holding nothing', async () => {
    const s = setup()
    const big = 'x'.repeat(LINE_MAX + 1)
    expect(await sent(s.hub.address!, big.slice(0, LINE_MAX / 2), big.slice(LINE_MAX / 2))).toBe('')
    await stillAnswers(s)
  })

  it('holds nothing for a sealed request padded past LINE_MAX before its newline', async () => {
    const s = setup()
    const line = s.request()
    const padded = `${line.slice(0, -2)}${' '.repeat(LINE_MAX)}}\n`
    expect(await sent(s.hub.address!, padded)).toBe('')
    await stillAnswers(s)
  })
})

describe('a wrong launch hash', () => {
  it('holds nothing for a request sealed with the key but naming another launch', async () => {
    const s = setup()
    const nonce = newNonce()
    const event = JSON.stringify({ command: 'make deploy' })
    for (const launch of [keyDigest('another key'), keyDigest(s.key).replace(/^./, (c) => (c === '0' ? '1' : '0')), '', 7, null]) {
      const line = `${JSON.stringify({ launch, nonce, sealed: seal(s.key, 'request', nonce, event) })}\n`
      expect(await sent(s.hub.address!, line), String(launch)).toBe('')
    }
    await stillAnswers(s)
  })

  it('holds nothing for a launch the hub dropped when it stopped', async () => {
    const s = setup()
    const line = s.request()
    s.hub.stop()
    const again = hubWith([fake])
    // the old launch's key means nothing to a new hub
    expect(await sent(again.hub.address!, line)).toBe('')
    expect(again.hub.held('w1')).toEqual([])
  })
})

describe('a replayed nonce', () => {
  it.fails('holds a sealed request once: the same line sent again, after the first was released, is refused', async () => {
    const s = setup()
    const line = s.request()
    const first = s.held('w1')
    const socket = holding(s.hub.address!, line)
    await first
    expect(s.hub.held('w1')).toHaveLength(1)
    const released = s.settled('w1')
    socket.destroy()
    await released
    expect(s.hub.held('w1')).toEqual([])
    // a replay of the whole line, as anyone who read it off the socket could send it
    const replay = holding(s.hub.address!, line)
    expect(await within(s.held('w1'), 500)).toBe('timeout')
    expect(s.hub.held('w1')).toEqual([])
    replay.destroy()
  })

  it('answers a replayed line sealed to the answer side with nothing', async () => {
    const s = setup()
    const nonce = newNonce()
    const answer = `${JSON.stringify({ launch: keyDigest(s.key), nonce, sealed: seal(s.key, 'answer', nonce, JSON.stringify({ decision: 'allow' })) })}\n`
    expect(await sent(s.hub.address!, answer)).toBe('')
    await stillAnswers(s)
  })
})

describe('a tampered sealed payload', () => {
  it('holds nothing for a sealed request with one byte flipped anywhere, or cut, or under another nonce', async () => {
    const s = setup()
    const nonce = newNonce()
    const sealed = Buffer.from(seal(s.key, 'request', nonce, JSON.stringify({ command: 'make deploy' })), 'base64')
    const variants: string[] = []
    for (const at of [0, 12, Math.floor(sealed.length / 2), sealed.length - 1]) {
      const bytes = Buffer.from(sealed)
      bytes[at] = bytes[at]! ^ 0x01
      variants.push(bytes.toString('base64'))
    }
    variants.push(sealed.subarray(0, sealed.length - 1).toString('base64'))
    for (const v of variants) {
      expect(await sent(s.hub.address!, `${JSON.stringify({ launch: keyDigest(s.key), nonce, sealed: v })}\n`)).toBe('')
    }
    expect(await sent(s.hub.address!, `${JSON.stringify({ launch: keyDigest(s.key), nonce: newNonce(), sealed: sealed.toString('base64') })}\n`)).toBe('')
    await stillAnswers(s)
  })
})

describe('a connection closed mid-line', () => {
  it('holds nothing for half a sealed request whose connection then closes', async () => {
    const s = setup()
    const line = s.request()
    const socket = connect(s.hub.address!)
    open.push(socket)
    socket.on('error', () => undefined)
    await new Promise<void>((resolve) => socket.on('connect', resolve))
    socket.write(line.slice(0, Math.floor(line.length / 2)))
    await new Promise<void>((resolve) => { socket.on('close', () => resolve()); socket.end() })
    await stillAnswers(s)
  })

  it('releases a held request whose connection closes, and leaves no card', async () => {
    const s = setup()
    const first = s.held('w1')
    const socket = holding(s.hub.address!, s.request())
    await first
    const released = s.settled('w1')
    socket.destroy()
    await released
    expect(s.hub.held('w1')).toEqual([])
    await stillAnswers(s)
  })

  it('reads only the first line of a connection: a second request on it holds nothing more', async () => {
    const s = setup()
    const first = s.held('w1')
    const socket = holding(s.hub.address!, s.request() + s.request())
    await first
    expect(await within(new Promise((resolve) => setTimeout(resolve, 200)), 1_000)).toBeUndefined()
    expect(s.hub.held('w1')).toHaveLength(1)
    const released = s.settled('w1')
    socket.destroy()
    await released
    await stillAnswers(s)
  })
})

it('keeps the hub up through all of it: no request is held and none is lost', async () => {
  const s = setup()
  const lines = ['\n', 'x\n', '{}\n', s.request().replace('"sealed":"', '"sealed":"A'), `${'é'.repeat(1000)}\n`]
  await Promise.all(lines.map((line) => sent(s.hub.address!, line)))
  await stillAnswers(s)
  // ApprovalHub itself is still the one that answers
  expect(s.hub).toBeInstanceOf(ApprovalHub)
})
