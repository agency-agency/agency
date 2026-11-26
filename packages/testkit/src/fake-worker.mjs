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
//   FAKE:crash           write to stderr and exit 1
//   FAKE:summary=<text>  use <text> as the report summary (up to the end of its line)
// A brief that holds JSON (the floor's brief, in argv or in its file) is read as its string values, each starting a line.
//
// Environment:
//   HC_TERMINAL_ID, AGENCY_TICKET, AGENCY_ASSIGNMENT  printed once at startup
//   FAKE_WORKER_STEP_MS  pause between steps in ms (default 200)
//   AGENCY_BIN           agency command (default 'agency')
//   FAKE_WORKER_REPORT   JSON argv template (default ["report","{state}","{summary}"])

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const APP = 'fake-worker'
const STEP = Number(process.env.FAKE_WORKER_STEP_MS ?? 200)
const MARKER = /FAKE:(fail|silent|exit0|blocked|crash|hold)\b/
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

async function main() {
  const args = process.argv.slice(2)
  const given = args.join(' ')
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
  } else if (marker === 'fail') {
    if (report('failed', summary)) osc('state=error')
    await stayAlive()
  } else {
    if (report('ready', summary)) osc('state=done')
    await stayAlive()
  }
}

process.on('SIGTERM', () => process.exit(0))
process.on('SIGHUP', () => process.exit(0))

main().catch((error) => {
  process.stderr.write(`fake-worker: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
