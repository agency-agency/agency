#!/usr/bin/env node
// fake-brain.mjs: the program that stands in for the brain worker in end-to-end tests.
//
// It reads candidate cards on stdin, finds eval ids, and decides each new id once. A line that names an eval_id (the
// floor's card also carries the trigger_id) decides only that; a line with only a trigger_id decides that. A JSON line
// whose `kind` is not `candidate` (the floor's notices and relays, such as `worker_report`, which name their Ticket's
// trigger_id) decides nothing.
// A line containing FAKE:ignore is decided 'ignore'; every other new id is 'accept'.
// A line exactly 'quit' exits 0.
//
// Environment:
//   HC_TERMINAL_ID       printed once at startup
//   AGENCY_BIN           agency command (default 'agency')
//   FAKE_BRAIN_DECIDE    JSON argv template (default ["eval","decide","{evalId}","{outcome}"])
//   FAKE_BRAIN_OUTCOME   JSON object merged into every outcome

import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'

const APP = 'fake-brain'
const EVAL_ID = /\b(eval_id|evalId|trigger_id)["']?\s*[:=]\s*["']?([A-Za-z0-9][A-Za-z0-9_.:-]*)/g

const osc = (body) => {
  process.stdout.write(`\x1b]7501;${body}\x1b\\`)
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

function outcomeFor(decision) {
  let base = {}
  try {
    const parsed = JSON.parse(process.env.FAKE_BRAIN_OUTCOME ?? '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed
  } catch {
    base = {}
  }
  return { ...base, decision }
}

function decide(id, decision) {
  const outcome = outcomeFor(decision)
  const parts = template(process.env.FAKE_BRAIN_DECIDE, ['eval', 'decide', '{evalId}', '{outcome}'])
  const argv = fill(parts, { evalId: id, outcome: JSON.stringify(outcome) })
  const bin = process.env.AGENCY_BIN ?? 'agency'
  const result = spawnSync(bin, argv, { stdio: 'inherit' })
  const status = result.error ? (result.error.code ?? 'error') : result.status
  if (result.error) process.stderr.write(`fake-brain: decide failed (${status})\n`)
  process.stdout.write(`fake-brain decided ${id} ${decision} (exit ${status})\n`)
}

const decided = new Set()

const terminal = process.env.HC_TERMINAL_ID ?? '?'
process.stdout.write(`fake-brain ready terminal=${terminal}\n`)
osc(`state=idle:app=${APP}`)

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
/** Whether `line` is one of the floor's JSON messages other than a candidate card. */
function notCard(line) {
  try {
    const parsed = JSON.parse(line)
    return !!parsed && typeof parsed === 'object' && typeof parsed.kind === 'string' && parsed.kind !== 'candidate'
  } catch {
    return false
  }
}

rl.on('line', (line) => {
  if (line === 'quit') process.exit(0)
  if (notCard(line)) return
  const matches = [...line.matchAll(EVAL_ID)]
  // A floor's candidate card names its eval_id and its trigger_id: the Eval is the one to decide.
  const named = matches.some((match) => match[1] !== 'trigger_id')
  for (const match of matches) {
    if (named && match[1] === 'trigger_id') continue
    const id = match[2]
    if (decided.has(id)) continue
    decided.add(id)
    osc('state=working')
    decide(id, line.includes('FAKE:ignore') ? 'ignore' : 'accept')
    osc('state=idle')
  }
})
rl.on('close', () => process.exit(0))

process.on('SIGTERM', () => process.exit(0))
process.on('SIGHUP', () => process.exit(0))
