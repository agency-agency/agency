// The relay as Claude Code runs it: a child process with the hook event on stdin. Its answer must be byte for byte
// what the adapter printed, and every failure prints nothing, so Claude's own dialog stands.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { claudeApprovals } from '../src/claude.ts'
import {
  isNonce,
  keyDigest,
  lineObject,
  newNonce,
  preloaded,
  relayOptions,
  SEAL_LABEL,
  seal,
  unseal,
} from '../bin/approval-relay.mjs'
import { RELAY_PATH } from '../src/hub.ts'
import { ask, fixture, hubWith, relayEnv, tempRoot, within, type CommandHook } from './helpers.ts'

const ourHook = (args: string[]): CommandHook => {
  const path = args[args.indexOf('--settings') + 1]!
  const settings = JSON.parse(readFileSync(path, 'utf8')) as { hooks: { PermissionRequest: { hooks: CommandHook[] }[] } }
  return settings.hooks.PermissionRequest.at(-1)!.hooks[0]!
}
const recorded = fixture('claude-hook-events-2.1.330.jsonl')
const firstWrite = recorded.find((event) => event['tool_name'] === 'Write')!

function claudeHub() {
  const made = hubWith([claudeApprovals])
  const hook = ourHook(made.hub.launchArgs('claude', 'w1', [], '2.1.331')!)
  return { ...made, hook }
}

describe('the relay process', () => {
  it('pipes a recorded hook event to the hub, which holds it; an allow comes back on stdout byte for byte', async () => {
    const { hub, held, hook } = claudeHub()
    const line = readFileSync(new URL('../fixtures/claude-hook-events-2.1.330.jsonl', import.meta.url), 'utf8').split('\n')[0]!
    const holding = held('w1')
    const asked = ask(hook, line)
    await holding
    const [card] = hub.held('w1')
    expect(card).toMatchObject({ tool: 'Write', title: 'Write file', description: 'hello-ovis.txt', command: 'hello\n안녕 "quoted"' })
    expect(hub.settle('w1', card!.id, 'allow')).toBe(true)
    const { code, stdout, stderr } = await asked.done()
    expect(code).toBe(0)
    expect(stderr).toBe('')
    expect(stdout).toBe(claudeApprovals.toAnswer('allow'))
    expect(stdout).toBe('{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}')
  })

  it('prints a deny byte for byte, and "{}" for no decision', async () => {
    const { hub, held, hook } = claudeHub()
    let holding = held('w1')
    let asked = ask(hook, firstWrite)
    await holding
    hub.settle('w1', hub.held('w1')[0]!.id, 'deny')
    expect((await asked.done()).stdout).toBe(claudeApprovals.toAnswer('deny'))
    holding = held('w1')
    asked = ask(hook, firstWrite)
    await holding
    hub.settle('w1', hub.held('w1')[0]!.id, null)
    expect((await asked.done()).stdout).toBe('{}')
  })

  it('prints nothing and exits 0 when the hub is not there, the key file is missing or empty, or the key is wrong', async () => {
    const { hub, hook, root } = claudeHub()
    const keyFile = hook.args[hook.args.indexOf('--launch-file') + 1]!
    const swap = (name: string, value: string) => {
      const args = [...hook.args]
      args[args.indexOf(name) + 1] = value
      return { ...hook, args }
    }
    const empty = join(root, 'empty.key')
    writeFileSync(empty, '')
    const wrong = join(root, 'wrong.key')
    writeFileSync(wrong, 'not-the-key')
    const cases = [
      swap('--socket', join(root, 'nowhere.sock')),
      swap('--launch-file', join(root, 'missing.key')),
      swap('--launch-file', empty),
      swap('--launch-file', wrong),
    ]
    for (const variant of cases) {
      expect(await within(ask(variant, firstWrite).done())).toEqual({ code: 0, stdout: '', stderr: '' })
    }
    expect(hub.held('w1')).toEqual([])
    expect(readFileSync(keyFile, 'utf8').length).toBeGreaterThan(20)
  })

  it('prints nothing on stdout and exits 1, never 2 (a deny to Claude), when its arguments are missing', async () => {
    const done = await ask({ command: process.execPath, args: [RELAY_PATH, '--socket'] }, firstWrite).done()
    expect(done.stdout).toBe('')
    expect(done.code).toBe(1)
    expect(done.stderr).toContain('usage:')
  })

  it('prints nothing for an event over LINE_MAX, and the hub holds nothing', async () => {
    const { hub, hook } = claudeHub()
    const event = JSON.stringify({ ...firstWrite, tool_input: { file_path: '/work/proj/x', content: 'x'.repeat(2 * 1024 * 1024) } })
    expect(await within(ask(hook, event).done())).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(hub.held('w1')).toEqual([])
  })

  it('refuses to relay when node was given a preload, by NODE_OPTIONS or by its own flags', async () => {
    const { hub, hook, root } = claudeHub()
    const noop = join(root, 'noop.cjs')
    writeFileSync(noop, '// loads, prints nothing\n')
    const byOptions = await within(ask(hook, firstWrite, { env: relayEnv({ NODE_OPTIONS: `--require ${noop}` }) }).done())
    expect(byOptions).toEqual({ code: 0, stdout: '', stderr: '' })
    const byFlag = await within(ask({ command: hook.command, args: ['--import', `file://${noop}`, ...hook.args] }, firstWrite).done())
    expect(byFlag).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(hub.held('w1')).toEqual([])
  })
})

describe('the wire', () => {
  it('tells a preload in execArgv or NODE_OPTIONS', () => {
    for (const argv of [['-r', 'x'], ['--require', 'x'], ['--require=x'], ['--import', 'x'], ['--import=x'], ['--loader', 'x'], ['--experimental-loader=x']]) {
      expect(preloaded(argv), argv.join(' ')).toBe(true)
    }
    for (const options of ['--require x', '--max-old-space-size=100 --import=x', '"--import=x"', '-r x']) expect(preloaded([], options), options).toBe(true)
    expect(preloaded([])).toBe(false)
    expect(preloaded(['--expose-internals', '--experimental-transform-types', '--disable-warning=ExperimentalWarning'])).toBe(false)
    expect(preloaded([], '--max-old-space-size=4096 --enable-source-maps')).toBe(false)
    expect(preloaded(['--required-thing'])).toBe(false)
  })

  it('seals a text to one key, side and nonce, and refuses anything else', () => {
    const key = 'k'.repeat(43)
    const nonce = newNonce()
    expect(isNonce(nonce)).toBe(true)
    const sealed = seal(key, 'request', nonce, 'hello')
    expect(unseal(key, 'request', nonce, sealed)).toBe('hello')
    expect(unseal(key, 'answer', nonce, sealed)).toBeNull()
    expect(unseal(key, 'request', newNonce(), sealed)).toBeNull()
    expect(unseal(`${key}x`, 'request', nonce, sealed)).toBeNull()
    const bytes = Buffer.from(sealed, 'base64')
    bytes[14] = bytes[14]! ^ 1
    expect(unseal(key, 'request', nonce, bytes.toString('base64'))).toBeNull()
    expect(unseal(key, 'request', nonce, 'AAAA')).toBeNull()
    expect(unseal(key, 'request', nonce, 7)).toBeNull()
    expect(seal(key, 'request', nonce, 'hello')).not.toBe(sealed)
    expect(SEAL_LABEL).toBe('factory-floor approvals seal')
    expect(keyDigest(key)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reads its options and one JSON object per line', () => {
    expect(relayOptions(['--socket', '/s', '--launch-file', '/k'])).toEqual({ socket: '/s', launchFile: '/k' })
    expect(relayOptions(['--socket', '/s'])).toBeNull()
    expect(relayOptions(['--socket', '', '--launch-file', '/k'])).toBeNull()
    expect(lineObject('{"a":1}')).toEqual({ a: 1 })
    for (const line of ['[]', 'null', '7', '{', '"x"']) expect(lineObject(line), line).toBeNull()
  })

  it('is plain JavaScript with no import but node built-ins', () => {
    const source = readFileSync(RELAY_PATH, 'utf8')
    const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1])
    expect(imports.length).toBeGreaterThan(0)
    expect(imports.every((name) => name!.startsWith('node:'))).toBe(true)
    expect(tempRoot()).toMatch(/^\/tmp\//)
  })
})
