#!/usr/bin/env node
// fake-worker.mjs: the program the floor launches in a real terminal in place of an agent.
//
// Markers in the brief (the first one found wins):
//   FAKE:fail            report failed, then state=error
//   FAKE:silent          no report; every stdin line goes working then idle
//   FAKE:exit0           exit 0 without reporting
//   FAKE:blocked         ask a question, wait for one stdin line, then report ready
//   FAKE:hold            stay working until one stdin line arrives, then report ready (a test that must see the worker
//                        working releases it: the worker leaves working on the test's word, never on a clock)
//   FAKE:inbox           wait for the floor's doorbell line (a message waits) and print `INBOX RUNG`; on the stdin line `read`,
//                        read the inbox with `agency inbox read` and print it as `INBOX READ <text>`; on the line `ack`,
//                        acknowledge with `agency inbox ack`, then report ready (a drill sees each state in between)
//   FAKE:crash           write to stderr and exit 1
//   FAKE:summary=<text>  use <text> as the report summary (up to the end of its line)
// FAKE_WORKER_MODE=serve (a standing worker that takes Tickets): ignore the argv brief, and report `ready` for each line the floor
// types (the lines that arrive together), with its FAKE:summary=<text> (or the default), so one program works Ticket after Ticket.
// A brief that holds JSON (the floor's brief, in argv or in its file) is read as its string values, each starting a line.
//
// Environment:
//   HC_TERMINAL_ID, AGENCY_TICKET, AGENCY_ASSIGNMENT  printed once at startup
//   FAKE_WORKER_STEP_MS  pause between steps in ms (default 200)
//   AGENCY_BIN           agency command (default 'agency')
//   FAKE_WORKER_REPORT   JSON argv template (default ["report","{state}","{summary}"])
//   FAKE_WORKER_TRANSCRIPT=claude  with `--session-id <id>` in argv, the worker also writes a Claude Code 2.1.331
//                        transcript of its one turn at <CLAUDE_CONFIG_DIR or ~/.claude>/projects/<cwd as Claude names it>/<id>.jsonl,
//                        as a real haiku floor worker does (N4): its responses before the report, then, after the report and
//                        FAKE_WORKER_TAIL_MS (default 1000), the closing response and the turn's end. FAKE_WORKER_TOKENS
//                        (default "145,91,98,70", the counts measured on haiku) gives each response's output tokens; the last
//                        one is the closing response.

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const APP = 'fake-worker'
const STEP = Number(process.env.FAKE_WORKER_STEP_MS ?? 200)
const MARKER = /FAKE:(fail|silent|exit0|blocked|crash|hold|inbox)\b/
const SUMMARY = /FAKE:summary=([^\r\n]*)/

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const osc = (body) => {
  process.stdout.write(`\x1b]7501;${body}\x1b\\`)
}

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')

const lines = []
const waiters = []
let closed = false

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const waiter = waiters.shift()
  if (waiter) waiter(line)
  else lines.push(line)
})
rl.on('close', () => {
  closed = true
  for (const waiter of waiters.splice(0)) waiter(undefined)
})

function nextLine() {
  if (lines.length > 0) return Promise.resolve(lines.shift())
  if (closed) return Promise.resolve(undefined)
  return new Promise((resolve) => waiters.push(resolve))
}

function nextLineWithin(ms) {
  if (lines.length > 0) return Promise.resolve(lines.shift())
  if (closed) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const at = waiters.indexOf(waiter)
      if (at >= 0) waiters.splice(at, 1)
      resolve(undefined)
    }, ms)
    const waiter = (line) => { clearTimeout(timer); resolve(line) }
    waiters.push(waiter)
  })
}

function template(raw, fallback) {
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((value) => String(value))
  } catch {
    return fallback
  }
  return fallback
}

function fill(parts, values) {
  return parts.map((part) => {
    let out = part
    for (const [key, value] of Object.entries(values)) out = out.split(`{${key}}`).join(value)
    return out
  })
}

/**
 * The text the markers are read in. The floor writes a brief as one line of JSON (title, assignment, the Trigger's text), so
 * a JSON brief is read as its string values, one after another on lines of their own: a marker then ends where its line of
 * the Trigger's text ends, not at the end of the JSON. Any other brief is read as it is.
 */
function briefText(raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return raw
  }
  if (parsed === null || typeof parsed !== 'object') return raw
  const strings = []
  const walk = (value) => {
    if (typeof value === 'string') strings.push(value)
    else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) walk(item)
  }
  walk(parsed)
  return strings.join('\n')
}

/**
 * The Claude Code transcript of the worker's one turn (FAKE_WORKER_TRANSCRIPT=claude), or null: `before` writes the prompt and
 * every response but the last (each a tool call, the last of them the report), `after` the closing response and the turn's end.
 */
function claudeTranscript(args, brief) {
  if (process.env.FAKE_WORKER_TRANSCRIPT !== 'claude') return null
  const at = args.indexOf('--session-id')
  const session = at >= 0 ? args[at + 1] : undefined
  const cwd = process.cwd()
  const project = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  if (!session || project.length > 200) return null
  const dir = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', project)
  const path = join(dir, `${session}.jsonl`)
  const counts = (process.env.FAKE_WORKER_TOKENS ?? '145,91,98,70').split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0)
  const now = () => new Date().toISOString()
  const write = (row) => {
    mkdirSync(dir, { recursive: true })
    appendFileSync(path, `${JSON.stringify({ uuid: randomUUID(), timestamp: now(), sessionId: session, cwd, version: '2.1.331', isSidechain: false, ...row })}\n`)
  }
  const response = (n, i, content, stop) => write({ type: 'assistant', requestId: `req-${i}`, message: { id: `msg-${session}-${i}`, type: 'message',
    model: 'claude-fake-1', role: 'assistant', content, stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: n } } })
  const result = (call, text) => write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: text, is_error: false }] } })
  return {
    path,
    before() {
      write({ type: 'user', message: { role: 'user', content: brief.slice(0, 2000) }, origin: { kind: 'human' }, permissionMode: 'default' })
      const tools = counts.slice(0, -1)
      tools.forEach((n, i) => {
        const last = i === tools.length - 1
        response(n, i + 1, [{ type: 'tool_use', id: `call-${i + 1}`, name: last ? 'mcp__orchestrator__orchestrator_report' : 'Bash', input: last ? { state: 'ready' } : { command: 'true' } }], 'tool_use')
        if (!last) result(`call-${i + 1}`, '')
      })
    },
    after() {
      const tools = counts.length - 1
      if (tools > 0) result(`call-${tools}`, 'reported')
      if (counts.length > 0) response(counts.at(-1), counts.length, [{ type: 'text', text: 'Done.' }], 'end_turn')
      write({ type: 'system', subtype: 'turn_duration', durationMs: 1000, isMeta: false })
    },
  }
}

function report(state, summary) {
  const parts = template(process.env.FAKE_WORKER_REPORT, ['report', '{state}', '{summary}'])
  const argv = fill(parts, { state, summary })
  const bin = process.env.AGENCY_BIN ?? 'agency'
  const result = spawnSync(bin, argv, { stdio: 'inherit' })
  if (result.error || result.status !== 0) {
    const detail = result.error ? (result.error.code ?? result.error.message) : result.status
    process.stderr.write(`fake-worker: report failed (${detail})\n`)
    osc('state=error')
    return false
  }
  return true
}

async function stayAlive() {
  while (true) {
    const line = await nextLine()
    if (line === undefined) return
    if (line === 'quit') {
      process.stdout.write('bye\n')
      return
    }
    osc('state=working')
    process.stdout.write(`got: ${line}\n`)
    await sleep(STEP)
    osc('state=done')
  }
}

async function staySilent() {
  while (true) {
    const line = await nextLine()
    if (line === undefined) return
    osc('state=working')
    await sleep(STEP)
    osc('state=idle')
  }
}

async function serve() {
  process.stdout.write(`fake-worker serving terminal=${process.env.HC_TERMINAL_ID ?? '?'}\n`)
  osc(`state=idle:app=${APP}`)
  while (true) {
    const first = await nextLine()
    if (first === undefined || first === 'quit') return
    // The floor types a brief of many lines: they arrive as lines, and one message ends where they stop for a moment.
    const batch = [first]
    for (let more = await nextLineWithin(400); more !== undefined; more = await nextLineWithin(400)) batch.push(more)
    osc('state=working')
    await sleep(STEP)
    const text = batch.map(briefText).join('\n')
    const ok = report('ready', SUMMARY.exec(text)?.[1] ?? 'fake worker finished')
    osc(ok ? 'state=done' : 'state=error')
  }
}

async function main() {
  if (process.env.FAKE_WORKER_MODE === 'serve') return serve()
  const args = process.argv.slice(2)
  // A `--session-id <id>` pair (FAKE_WORKER_TRANSCRIPT) is not the brief's.
  const at = args.indexOf('--session-id')
  const given = (at >= 0 ? [...args.slice(0, at), ...args.slice(at + 2)] : args).join(' ')
  const file = /Read your brief at (\S+)/.exec(given)
  const brief = briefText(file ? readFileSync(file[1], 'utf8') : given)

  const summary = SUMMARY.exec(brief)?.[1] ?? 'fake worker finished'
  const marker = MARKER.exec(brief)?.[1]

  const terminal = process.env.HC_TERMINAL_ID ?? '?'
  const ticket = process.env.AGENCY_TICKET ?? '?'
  const assignment = process.env.AGENCY_ASSIGNMENT ?? '?'
  process.stdout.write(`fake-worker ready terminal=${terminal} ticket=${ticket} assignment=${assignment}\n`)

  osc(`state=working:app=${APP}`)
  await sleep(STEP)

  if (marker === 'exit0') {
    process.exit(0)
  } else if (marker === 'crash') {
    process.stderr.write('fake-worker: crashing\n')
    process.exit(1)
  } else if (marker === 'silent') {
    osc('state=idle')
    await staySilent()
  } else if (marker === 'blocked') {
    osc(`state=blocked:kind=question:msg=${b64('fake-worker: proceed? (yes/no)')}`)
    process.stdout.write('QUESTION proceed? (yes/no)\n')
    const answer = await nextLine()
    if (answer === undefined) return
    osc('state=working')
    await sleep(STEP)
    if (report('ready', `${summary} (answer: ${answer})`)) osc('state=done')
    await stayAlive()
  } else if (marker === 'hold') {
    process.stdout.write('HOLD working until one line arrives\n')
    const line = await nextLine()
    if (line === undefined) return
    process.stdout.write(`released: ${line}\n`)
    osc('state=working')
    if (report('ready', summary)) osc('state=done')
    await stayAlive()
  } else if (marker === 'inbox') {
    const bin = process.env.AGENCY_BIN ?? 'agency'
    /** Waits for a stdin line that passes `test`; false when stdin ended first. */
    const awaitLine = async (test) => { for (;;) { const line = await nextLine(); if (line === undefined) return false; if (test(line)) return true } }
    /** Runs `agency inbox <verb>` and prints its answer on one line as `INBOX <label> <answer>`; false when it failed. */
    const inbox = (verb, label) => {
      const ran = spawnSync(bin, ['inbox', verb], { encoding: 'utf8' })
      if (ran.status !== 0) { process.stderr.write(`fake-worker: inbox ${verb} failed (${ran.status}): ${ran.stderr}\n`); osc('state=error'); return false }
      process.stdout.write(`INBOX ${label} ${ran.stdout.replace(/\s+/g, ' ').trim()}\n`)
      return true
    }
    process.stdout.write('INBOX waiting for the doorbell\n')
    if (!await awaitLine(line => /message from the agency floor waits/.test(line))) return
    process.stdout.write('INBOX RUNG\n')
    osc('state=done')
    if (!await awaitLine(line => line.trim() === 'read')) return
    osc('state=working')
    if (!inbox('read', 'READ')) return
    osc('state=done')
    if (!await awaitLine(line => line.trim() === 'ack')) return
    osc('state=working')
    if (!inbox('ack', 'ACK')) return
    if (report('ready', summary)) osc('state=done')
    await stayAlive()
  } else if (marker === 'fail') {
    if (report('failed', summary)) osc('state=error')
    await stayAlive()
  } else {
    const turn = claudeTranscript(args, brief)
    turn?.before()
    const reported = report('ready', summary)
    if (turn) {
      await sleep(Number(process.env.FAKE_WORKER_TAIL_MS ?? 1000))
      turn.after()
      process.stdout.write(`transcript ${turn.path}\n`)
    }
    if (reported) osc('state=done')
    await stayAlive()
  }
}

process.on('SIGTERM', () => process.exit(0))
process.on('SIGHUP', () => process.exit(0))

// A finished `main` ends the program: readline keeps an open stdin (a terminal's) alive, so `quit` would otherwise only print `bye`.
main().then(() => process.exit(0), (error) => {
  process.stderr.write(`fake-worker: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
