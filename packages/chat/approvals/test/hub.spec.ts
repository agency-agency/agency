// Derived from devswha/ovis@741a7f1d (MIT), server/approvals/hub.test.ts
// Changed: bun:test to vitest and Bun.spawn to node:child_process (helpers.ts); a pane is a worker; the Windows
// named-pipe case is replaced by the socket-path fallback; card labels (decision) are gone, cards settle by id; new
// cases for release, hold, the held-time limit, the launch cap and the folder's modes.
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { CLAUDE_HOOK_MIN_VERSION, claudeApprovals } from '../src/claude.ts'
import { ApprovalHub, hubAddress, LAUNCHES_MAX, type ApprovalAdapter } from '../src/hub.ts'
import { meetsMinVersion } from '../src/version.ts'
import { keyDigest, newNonce, seal, unseal } from '../bin/approval-relay.mjs'
import { ask, hubWith, keyOf, tempRoot, track, within, type CommandHook } from './helpers.ts'

const squatters: ReturnType<typeof createServer>[] = []
afterEach(() => {
  for (const squatter of squatters.splice(0)) squatter.close()
})

/** An agent whose hook takes `--hook <json>` and sends `{ command, words }`. */
const fake: ApprovalAdapter = {
  kind: 'fake',
  supports: (version) => meetsMinVersion(version, '1.0.0'),
  launchArgs: (args, hook) => [...args ?? [], '--hook', JSON.stringify(hook)],
  toCard: (event) => {
    const { command, words } = event as { command?: unknown; words?: unknown }
    return typeof command === 'string' ? { command, description: typeof words === 'string' ? words : null } : null
  },
  toAnswer: (decision) => JSON.stringify({ decision }),
}

const hubIn = (options: Parameters<typeof hubWith>[1] = {}) => hubWith([fake, claudeApprovals], options)
const hookOf = (args: string[]): CommandHook => JSON.parse(args[args.indexOf('--hook') + 1]!) as CommandHook

describe('which launches get the hook', () => {
  it('adds none to an agent the hub has no adapter for, and opens no listener for it', () => {
    const { hub } = hubIn()
    expect(hub.handles('codex')).toBe(false)
    expect(hub.launchArgs('codex', 'w1', ['--model', 'o3'], '1.2.3')).toEqual(['--model', 'o3'])
    expect(hub.launchArgs('codex', 'w1', undefined, '1.2.3')).toBeUndefined()
    expect(existsSync(hub.address!)).toBe(false)
  })

  it('adds none to a version its adapter does not support, or to one that could not be read', () => {
    const { hub } = hubIn()
    expect(hub.launchArgs('fake', 'w1', ['--x'], '0.9.0')).toEqual(['--x'])
    expect(hub.launchArgs('fake', 'w1', ['--x'], null)).toEqual(['--x'])
    expect(hub.launchArgs('fake', 'w1', ['--x'], '1.0.0')).toContain('--hook')
    expect(hub.launchArgs('claude', 'w1', undefined, '2.1.285')).toBeUndefined()
    expect(hub.launchArgs('claude', 'w1', undefined, null)).toBeUndefined()
    expect(hub.launchArgs('claude', 'w1', undefined, CLAUDE_HOOK_MIN_VERSION)?.[0]).toBe('--settings')
  })

  it('adds none once the hub has stopped, and opens no listener again', () => {
    const { hub } = hubIn()
    hub.stop()
    expect(hub.launchArgs('fake', 'w1', ['--x'], '1.0.0')).toEqual(['--x'])
    expect(existsSync(hub.address!)).toBe(false)
  })

  it('keeps at most LAUNCHES_MAX launches, dropping the oldest key first', () => {
    const { hub } = hubIn()
    const first = hookOf(hub.launchArgs('fake', 'w0', [], '1.0.0')!)
    const firstKey = first.args[first.args.indexOf('--launch-file') + 1]!
    expect(existsSync(firstKey)).toBe(true)
    for (let n = 1; n <= LAUNCHES_MAX; n++) hub.launchArgs('fake', `w${n}`, [], '1.0.0')
    expect(existsSync(firstKey)).toBe(false)
    expect(readdirSync(hub.dir).filter((name) => name.endsWith('.key'))).toHaveLength(LAUNCHES_MAX)
  })
})

describe('where the hub listens', () => {
  it('is hub.sock in its own folder while that path fits a socket', () => {
    expect(hubAddress('/state/h', '/run/user/1000')).toBe(join('/state/h', 'hub.sock'))
  })

  it('falls back to a folder of its own under the runtime folder for a long path, and to nowhere when that is long too', () => {
    const long = `/state/${'d'.repeat(100)}`
    const fallback = hubAddress(long, '/rt')!
    expect(fallback).toMatch(/^\/rt\/ff-approvals-[0-9a-f]{16}\/hub\.sock$/)
    expect(hubAddress(long, '/rt')).toBe(fallback)
    expect(hubAddress(`${long}x`, '/rt')).not.toBe(fallback)
    expect(hubAddress(long, null)).toBeNull()
    expect(hubAddress(long, `/${'r'.repeat(90)}`)).toBeNull()
  })

  it('answers through the fallback socket, whose folder is private', async () => {
    const root = tempRoot()
    const runtime = tempRoot('ffr-')
    const dir = join(root, 'd'.repeat(100))
    const { hub, held } = hubWith([fake], { runtimeDir: runtime }, dir)
    const hook = hookOf(hub.launchArgs('fake', 'w1', [], '1.0.0')!)
    expect(hook.args[hook.args.indexOf('--socket') + 1]).toBe(hub.address)
    expect(hub.address!.startsWith(`${runtime}/ff-approvals-`)).toBe(true)
    expect(statSync(join(hub.address!, '..')).mode & 0o777).toBe(0o700)
    expect(statSync(hub.address!).mode & 0o777).toBe(0o600)
    const holding = held('w1')
    const asked = ask(hook, { command: 'make deploy' })
    await holding
    expect(hub.settle('w1', hub.held('w1')[0]!.id, 'allow')).toBe(true)
    expect(await asked.answer()).toEqual({ decision: 'allow' })
    hub.stop()
    expect(existsSync(hub.address!)).toBe(false)
  })

  it('is a 0700 folder with a 0600 socket, cleared of an earlier run\'s keys and settings', () => {
    const root = tempRoot()
    const dir = join(root, 'h')
    const earlier = track(new ApprovalHub(dir, [fake], { runtimeDir: null }))
    earlier.launchArgs('fake', 'w1', [], '1.0.0')
    earlier.stop()
    writeFileSync(join(dir, 'stale.json'), '{}')
    const hub = track(new ApprovalHub(dir, [fake], { runtimeDir: null }))
    hub.launchArgs('fake', 'w1', [], '1.0.0')
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(hub.address!).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir).sort()).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.key$/), 'hub.sock'])
  })
})

describe('the channel', () => {
  it('holds a request apart from any screen, and answers it by its id', async () => {
    const { hub, held } = hubIn()
    const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
    const holding = held('w1')
    const asked = ask(hook, { command: 'make deploy', words: 'Deploy' })
    await holding
    const [request] = hub.held('w1')
    expect(request).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{16}$/), kind: 'fake', command: 'make deploy', description: 'Deploy',
      tool: 'fake', title: 'Approval', at: expect.any(Number),
    })
    expect(hub.held('w2')).toEqual([])
    expect(hub.settle('w1', '0'.repeat(16), 'allow')).toBe(false)
    expect(hub.settle('w2', request!.id, 'allow')).toBe(false)
    expect(hub.settle('w1', request!.id, 'allow')).toBe(true)
    expect(await asked.answer()).toEqual({ decision: 'allow' })
    expect(hub.held('w1')).toEqual([])
  })

  it('gives no decision at once on an event its adapter does not take', async () => {
    const { hub, held } = hubIn()
    const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
    expect(await Promise.race([ask(hook, { other: true }).answer(), held('w1').then(() => 'held')])).toEqual({ decision: null })
  })

  /** What the hub says to one raw line: its reply, or "" when it closed the connection without one. */
  const sent = (address: string, line: string) => new Promise<string>((resolve) => {
    let text = ''
    const socket = connect(address)
    socket.on('connect', () => socket.write(line))
    socket.on('data', (chunk) => { text += String(chunk) })
    socket.on('close', () => resolve(text))
    socket.on('error', () => undefined)
  })

  it('holds nothing for a request not sealed with the launch\'s key, nor for a line that is no request', async () => {
    const { hub, held } = hubIn()
    const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
    const key = keyOf(hook)
    const event = JSON.stringify({ command: 'make deploy' })
    const nonce = newNonce()
    const lines = [
      { launch: keyDigest(key), nonce, sealed: seal('another key', 'request', nonce, event) },
      { launch: keyDigest(key), nonce, sealed: seal(key, 'answer', nonce, event) },
      { launch: keyDigest(key), nonce: newNonce(), sealed: seal(key, 'request', nonce, event) },
      { launch: keyDigest(key), nonce: 'n\nrequest', sealed: seal(key, 'request', 'n\nrequest', event) },
      { launch: keyDigest(key), nonce, sealed: 'é'.repeat(64) },
      { launch: keyDigest(key), nonce, sealed: 7 },
      { launch: ['x'], nonce, sealed: '' },
    ].map((envelope) => `${JSON.stringify(envelope)}\n`)
    for (const line of [...lines, 'null\n', '[]\n', '7\n', '{\n', `${'x'.repeat(3 * 1024 * 1024)}`]) {
      // the hub reads a request whole before it closes the connection on it
      expect(await sent(hub.address!, line), line.slice(0, 80)).toBe('')
    }
    expect(hub.held('w1')).toEqual([])
    // and goes on answering
    const holding = held('w1')
    const asked = ask(hook, { command: 'make deploy' })
    await holding
    expect(hub.settle('w1', hub.held('w1')[0]!.id, 'deny')).toBe(true)
    expect(await asked.answer()).toEqual({ decision: 'deny' })
  })

  it('reads no event over 256 KiB of UTF-8, which the agent\'s terminal answers', async () => {
    const { hub, held } = hubIn()
    const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
    const command = 'é'.repeat(140 * 1024)
    expect(JSON.stringify({ command }).length).toBeLessThan(256 * 1024)
    expect(await Promise.race([ask(hook, { command }).answer(), held('w1').then(() => 'held')])).toBeNull()
  })

  it('takes no answer from a listener at its address that does not hold the key, and tells it neither the key nor the command', async () => {
    const { hub } = hubIn()
    const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
    const key = keyOf(hook)
    hub.stop()
    const heard: string[] = []
    const failures: string[] = []
    const squatter = createServer((socket) => socket.on('data', (chunk) => {
      heard.push(String(chunk))
      const { nonce, launch, sealed } = JSON.parse(String(chunk).split('\n')[0]!) as { nonce: string; launch: string; sealed: string }
      // all it could seal with, or read with: what it heard
      if (unseal(launch, 'request', nonce, sealed) !== null) failures.push('unsealed with the digest')
      socket.end(`${JSON.stringify({ sealed: seal(launch, 'answer', nonce, JSON.stringify({ decision: 'allow' })) })}\n`)
    }))
    squatters.push(squatter)
    await new Promise<void>((resolve) => squatter.listen(hub.address!, resolve))
    expect(await ask(hook, { command: 'make deploy' }).answer()).toBeNull()
    expect(failures).toEqual([])
    expect(heard.join('')).not.toContain(key)
    expect(heard.join('')).not.toContain('make deploy')
    expect(heard.join('')).toContain(keyDigest(key))
  })

  it('gives no decision once a request has been held for heldMs', async () => {
    const { hub, held } = hubIn({ heldMs: 300 })
    const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
    const holding = held('w1')
    const asked = ask(hook, { command: 'make deploy' })
    await holding
    expect(hub.held('w1')).toHaveLength(1)
    expect(await asked.answer()).toEqual({ decision: null })
    expect(hub.held('w1')).toEqual([])
  })
})

describe('release, when hc reports the status leaving blocked', () => {
  it('releases a request held longer than the grace with no decision, and keeps a newer one', async () => {
    let now = 10_000
    const { hub, held } = hubIn({ now: () => now })
    const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
    let holding = held('w1')
    const old = ask(hook, { command: 'make old' })
    await holding
    now += 5_000
    holding = held('w1')
    const fresh = ask(hook, { command: 'make fresh' })
    await holding
    now += 1_000
    expect(hub.release('w2', 'status working')).toBe(0)
    expect(hub.release('w1', 'status working')).toBe(1)
    expect(await old.answer()).toEqual({ decision: null })
    expect(hub.held('w1').map((entry) => entry.command)).toEqual(['make fresh'])
    expect(hub.release('w1', 'status idle', { graceMs: 0 })).toBe(1)
    expect(await fresh.answer()).toEqual({ decision: null })
  })

  it('never releases a request held through hold: only its holder does', () => {
    const now = 0
    const { hub } = hubIn({ now: () => now })
    const answers: (string | null)[] = []
    const release = hub.hold('w1', { kind: 'codex' }, { command: 'rm -rf build', description: null }, (decision) => answers.push(decision))!
    expect(hub.release('w1', 'status idle', { graceMs: 0 })).toBe(0)
    expect(hub.shown('w1', null)).toBeNull()
    expect(hub.held('w1')).toHaveLength(1)
    const [card] = hub.held('w1')
    expect(hub.settle('w1', card!.id, 'deny')).toBe(true)
    expect(answers).toEqual(['deny'])
    // a second request, answered elsewhere: its release answers nothing
    const second = hub.hold('w1', { kind: 'codex' }, { command: 'make', description: null }, (decision) => answers.push(decision))!
    second()
    expect(answers).toEqual(['deny'])
    expect(hub.held('w1')).toEqual([])
    // one the card could not show is not held
    expect(hub.hold('w1', { kind: 'codex' }, { command: 'echo ‮', description: null }, () => undefined)).toBeNull()
  })

  it('answers a held request with no decision when the hub stops', async () => {
    const { hub, held } = hubIn()
    const hook = hookOf(hub.launchArgs('fake', 'w1', undefined, '1.0.0')!)
    const holding = held('w1')
    const asked = ask(hook, { command: 'make deploy' })
    await holding
    const pinned: (string | null)[] = []
    hub.hold('w2', { kind: 'codex' }, { command: 'ls', description: null }, (decision) => pinned.push(decision))
    hub.stop()
    expect(await within(asked.answer())).toEqual({ decision: null })
    expect(pinned).toEqual([null])
    expect(hub.hold('w2', { kind: 'codex' }, { command: 'ls', description: null }, () => undefined)).toBeNull()
  })
})
