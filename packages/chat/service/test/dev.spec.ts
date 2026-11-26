// bin/chat-dev.mjs: the minimal end state (plan P3 §1): a transcript file served at /chat/file on 127.0.0.1, read-only
// and following, sends refused as unavailable; port 3082 refused. Run as a child under plain node (type stripping).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { claudeHome, cleanup, turnLines, userLine } from './helpers.ts'

const BIN = fileURLToPath(new URL('../bin/chat-dev.mjs', import.meta.url))

function serve(args: string[]): Promise<{ child: ChildProcess; base: string }> {
  const child = spawn(process.execPath, [BIN, ...args], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' } })
  cleanup(() => { if (child.exitCode === null) child.kill('SIGTERM') })
  let err = ''
  return new Promise((resolve, reject) => {
    child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
      err += chunk
      const m = /http:\/\/(127\.0\.0\.1:\d+)\/chat\//.exec(err)
      if (m) resolve({ child, base: `http://${m[1]}` })
    })
    child.on('exit', (code) => reject(new Error(`chat-dev exited ${code}: ${err}`)))
  })
}

describe('chat-dev', () => {
  it('serves a Claude transcript at /chat/file, follows it, and refuses a send as unavailable', { timeout: 60_000 }, async () => {
    const home = claudeHome()
    const path = home.write(turnLines('From the dev server.', 'Served.'))
    const { base } = await serve(['--file', path, '--harness', 'claude', '--port', '0', '--poll-ms', '20'])
    const snap = await (await fetch(`${base}/chat/api/file/snapshot`)).json() as { conversation: { turns: unknown[] }; worker: { bound: boolean } }
    expect(snap.worker.bound).toBe(true)
    expect(JSON.stringify(snap.conversation.turns)).toContain('From the dev server.')
    const page = await fetch(`${base}/chat/file`)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toContain("'wasm-unsafe-eval'")
    home.append(userLine('Appended later.'))
    let text = ''
    for (let i = 0; i < 100 && !text.includes('Appended later.'); i++) {
      await new Promise((r) => setTimeout(r, 30))
      text = await (await fetch(`${base}/chat/api/file/snapshot`)).text()
    }
    expect(text).toContain('Appended later.')
    const sent = await fetch(`${base}/chat/api/file/send`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ff-chat': '1' }, body: JSON.stringify({ text: 'hi', clientId: 'c1' }) })
    expect(await sent.json()).toEqual({ clientId: 'c1', state: 'refused', reason: 'unavailable' })
  })

  it('refuses port 3082, a missing mode and an unknown harness', () => {
    const run = (args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } })
    const reserved = run(['--file', '/nonexistent.jsonl', '--port', '3082'])
    expect(reserved.status).toBe(2)
    expect(reserved.stderr).toContain('3082')
    expect(run([]).status).toBe(2)
    expect(run(['--file', '/x.jsonl', '--harness', 'nope', '--port', '0']).status).toBe(2)
  })

  it('refuses --socket outside the hc sandbox (chat-dev never reaches a live core by accident)', () => {
    const env: Record<string, string> = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: process.env['HOME'] ?? '/tmp' }
    const out = spawnSync(process.execPath, [BIN, '--socket', '/tmp/ffc7-no-such.sock', '--port', '0'], { encoding: 'utf8', env })
    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/refusing --socket outside the hc sandbox/)
  })
})
