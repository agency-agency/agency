// The fake worker and fake brain run as plain child processes here, never inside a terminal host. A stub `agency`
// records each argv it is given, so a case can see which report or decision the program made.
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fakeBrainPath, fakeWorkerPath, parseSequences, validateBody } from '../src/index.ts'

interface Run { code: number | null; stdout: string; stderr: string; log: string[] }

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function stub(): { dir: string; bin: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ff-testkit-'))
  dirs.push(dir)
  const bin = join(dir, 'agency')
  writeFileSync(bin, '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$STUB_LOG"\n')
  chmodSync(bin, 0o755)
  return { dir, bin, log: join(dir, 'calls.log') }
}

function run(program: string, args: string[], stdinText = '', env: Record<string, string> = {}): Promise<Run> {
  const agency = stub()
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [program, ...args], {
      env: { PATH: process.env['PATH'] ?? '', AGENCY_BIN: agency.bin, STUB_LOG: agency.log, FAKE_WORKER_STEP_MS: '10', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code) => {
      const log = existsSync(agency.log) ? readFileSync(agency.log, 'utf8').split('\n').filter(Boolean) : []
      resolve({ code, stdout, stderr, log })
    })
    child.stdin.end(stdinText)
  })
}

const worker = (brief: string, stdinText = '', env: Record<string, string> = {}) =>
  run(fakeWorkerPath, brief === '' ? [] : brief.split(' '), stdinText, env)

const bodies = (out: Run) => {
  const found = parseSequences(out.stdout)
  for (const body of found) expect(validateBody(body).ok, body).toBe(true)
  return found
}

describe('fake worker', () => {
  it('reports ready, says done and stays until stdin ends', async () => {
    const out = await worker('do the thing')
    expect(out.log).toEqual(['report ready fake worker finished'])
    expect(bodies(out).slice(0, 2)).toEqual(['state=working:app=fake-worker', 'state=done'])
    expect(out.stdout).toContain('fake-worker ready terminal=? ticket=? assignment=?')
    expect(out.code).toBe(0)
  }, 10_000)

  it('reports failed and says error on FAKE:fail', async () => {
    const out = await worker('FAKE:fail')
    expect(out.log).toEqual(['report failed fake worker finished'])
    expect(bodies(out)).toContain('state=error')
  }, 10_000)

  it('exits 0 without a report on FAKE:exit0, and 1 on FAKE:crash', async () => {
    const exit0 = await worker('FAKE:exit0')
    expect(exit0.code).toBe(0)
    expect(exit0.log).toEqual([])
    expect(bodies(exit0)).not.toContain('state=done')
    const crash = await worker('FAKE:crash')
    expect(crash.code).toBe(1)
    expect(crash.log).toEqual([])
  }, 10_000)

  it('ends turns without a report on FAKE:silent', async () => {
    const out = await worker('FAKE:silent', 'nudge\n')
    expect(out.log).toEqual([])
    expect(bodies(out)).toEqual(['state=working:app=fake-worker', 'state=idle', 'state=working', 'state=idle'])
  }, 10_000)

  it('asks, waits for the answer and then reports on FAKE:blocked', async () => {
    const out = await worker('FAKE:blocked', 'yes\n')
    const found = bodies(out)
    expect(found[0]).toBe('state=working:app=fake-worker')
    expect(found[1]).toMatch(/^state=blocked:kind=question:msg=/)
    expect(out.log).toEqual(['report ready fake worker finished (answer: yes)'])
  }, 10_000)

  it('stays working on FAKE:hold until one stdin line arrives, then reports ready', async () => {
    const held = await worker('FAKE:hold')
    expect(held.log).toEqual([])
    expect(bodies(held)).toEqual(['state=working:app=fake-worker'])
    expect(held.stdout).toContain('HOLD working until one line arrives')
    const released = await worker('FAKE:hold', 'go on\n')
    expect(released.log).toEqual(['report ready fake worker finished'])
    expect(bodies(released).slice(0, 3)).toEqual(['state=working:app=fake-worker', 'state=working', 'state=done'])
    expect(released.stdout).toContain('released: go on')
  }, 10_000)

  it('takes the summary from FAKE:summary=', async () => {
    const out = await worker('FAKE:summary=all good')
    expect(out.log).toEqual(['report ready all good'])
  }, 10_000)

  it('reads the brief from the file a "Read your brief at" line names', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-testkit-'))
    dirs.push(dir)
    const brief = join(dir, 'brief.md')
    writeFileSync(brief, 'FAKE:fail\n')
    const out = await worker(`Read your brief at ${brief}`)
    expect(out.log).toEqual(['report failed fake worker finished'])
  }, 10_000)

  it('reads the markers in the strings of a JSON brief, as the floor writes one, each ending with its own line', async () => {
    const json = JSON.stringify({ note: 'how a worker ends', ticket_id: 't1', title: 'node b1',
      trigger: { trigger_id: 'workflow:r1:b1', text: 'Read both files.\nFAKE:summary={"a1":"alpha","a2":"beta"}\nChange nothing.' } })
    const inArgv = await run(fakeWorkerPath, [json])
    expect(inArgv.log).toEqual(['report ready {"a1":"alpha","a2":"beta"}'])
    const dir = mkdtempSync(join(tmpdir(), 'ff-testkit-'))
    dirs.push(dir)
    const brief = join(dir, 'brief.json')
    writeFileSync(brief, json)
    const inFile = await worker(`Read your brief at ${brief}`)
    expect(inFile.log).toEqual(['report ready {"a1":"alpha","a2":"beta"}'])
  }, 10_000)

  it('types the report argv from FAKE_WORKER_REPORT', async () => {
    const out = await worker('x', '', { FAKE_WORKER_REPORT: '["report","--state","{state}","--","{summary}"]' })
    expect(out.log).toEqual(['report --state ready -- fake worker finished'])
  }, 10_000)
})

describe('fake brain', () => {
  it('decides each eval id once, ignoring on FAKE:ignore', async () => {
    const out = await run(fakeBrainPath, [], '{"eval_id":"e1","text":"x"}\n{"eval_id":"e1"}\neval_id=e2 FAKE:ignore\n')
    expect(out.log).toEqual(['eval decide e1 {"decision":"accept"}', 'eval decide e2 {"decision":"ignore"}'])
    expect(bodies(out)[0]).toBe('state=idle:app=fake-brain')
    expect(out.code).toBe(0)
  }, 10_000)

  it('decides only the eval_id of a floor\'s card, which also names its trigger_id', async () => {
    const card = '{"kind":"candidate","eval_id":"e9","trigger_id":"direct:abc","text":"x"}\n'
    const out = await run(fakeBrainPath, [], card)
    expect(out.log).toEqual(['eval decide e9 {"decision":"accept"}'])
  }, 10_000)

  it('decides nothing for the floor\'s notices, which name their Ticket\'s trigger_id', async () => {
    const notice = '{"kind":"worker_report","ticket":{"ticket_id":"t1","state":"completed"},"trigger_id":"intent:hello","state":"ready"}\n'
    const out = await run(fakeBrainPath, [], `${notice}{"kind":"candidate","eval_id":"e8","trigger_id":"direct:x"}\n`)
    expect(out.log).toEqual(['eval decide e8 {"decision":"accept"}'])
  }, 10_000)

  it('merges FAKE_BRAIN_OUTCOME into the outcome', async () => {
    const out = await run(fakeBrainPath, [], 'trigger_id: e3\n', { FAKE_BRAIN_OUTCOME: '{"title":"t"}' })
    expect(out.log).toEqual(['eval decide e3 {"title":"t","decision":"accept"}'])
  }, 10_000)
})
