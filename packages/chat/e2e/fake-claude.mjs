#!/usr/bin/env node
// fake-claude.mjs: a deterministic stand-in for Claude Code, for the chat end-to-end runs (plan P3 C10). It costs no
// subscription, talks to no model and never executes a command. Zero dependencies: node: built-ins only.
//
//   fake-claude [--session-id <uuid>] [--settings <file|json>]... [--version]
//
// What it does, in Claude Code 2.1.33x's shapes (the reader-claude and approvals fixtures):
// - `--version` prints `2.1.331 (Claude Code)` and exits, writing nothing.
// - Reads CLAUDE_CONFIG_DIR (else ~/.claude). Writes <configDir>/sessions/<pid>.json with procStart = field 22 of
//   /proc/self/stat, and appends JSONL to <configDir>/projects/<claudeProjectDir(cwd)>/<session>.jsonl: user,
//   assistant (text, tool_use), user tool_result, the stop mark, system turn_duration.
// - OSC 7501 with app=claude-code: idle at start, working on a prompt, blocked kind=permission while a permission
//   dialog stands, done at the end of a turn (hc bumps turn when the root leaves working), idle after an interrupt.
// - Reads stdin raw and asks for bracketed paste (DECSET 2004): a paste, then Enter, submits the prompt. Esc
//   interrupts a turn; ctrl+c or ctrl+d on an empty prompt exits.
// - Prompt grammar: `say <text>` answers <text>; `run <cmd>` asks to run <cmd> with the Bash tool; `stream <n> [<word>]`
//   (N3) draws an answer of <n> numbered lines on the screen one line per FAKE_CLAUDE_STREAM_MS (default 500), its
//   last line <word> (default END), and writes the text block to the transcript only when it is whole, as Claude Code
//   2.1.331 does (L1). FAKE_CLAUDE_STREAM_PLANT (N3b): text put at the end of line 3 of that answer (a fake token,
//   for the live preview's redaction proof). `slowrun <cmd>` (FXB) is `run`, but OSC 7501 says `blocked` only
//   FAKE_CLAUDE_BLOCKED_LAG_MS (default 1500) after the dialog is drawn, as Claude's word lags its dialog (waves/S6.md,
//   defect B); the report is dropped if the dialog was answered first. Anything else gets a one-line help answer.
// - `run`: runs the matching PermissionRequest hooks of the --settings files (exec form `{command, args}` with no
//   shell, or shell form `{command}`) with a hook event on stdin, and draws its own dialog at the same time; the first
//   answer wins. The hook gets up to 60 s (or its `timeout`). Its allow writes tool_use and tool_result
//   `ran: <cmd>`; its deny writes the tool_result `denied: <message>` and, with interrupt, the stop mark. No hook
//   output (or `{}`) leaves the dialog standing: `y` and Enter allows, `n` and Enter or Esc denies. A hook still
//   open when the dialog was answered is left alone; its later answer is ignored (as Ovis measured on 2.1.330).
// - UserPromptSubmit and Stop hooks are told (their output is ignored); SessionStart runs with source `startup`.
//
// FAKE_CLAUDE_STEP_MS (default 300) is the pause before each answer. FAKE_CLAUDE_LOG names a file for a trace of what
// it did (never the screen, which stays quiet while idle: hc's send waits for a quiet screen).
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const VERSION = '2.1.331'
const APP = 'claude-code'
const MODEL = 'claude-fake-1'
const STEP_MS = Number(process.env.FAKE_CLAUDE_STEP_MS ?? 300)
const STREAM_MS = Number(process.env.FAKE_CLAUDE_STREAM_MS ?? 500)
const STREAM_PLANT = process.env.FAKE_CLAUDE_STREAM_PLANT ?? ''
const BLOCKED_LAG_MS = Number(process.env.FAKE_CLAUDE_BLOCKED_LAG_MS ?? 1500)
const PERMISSION_WAIT_MS = 60_000
const TOLD_WAIT_MS = 10_000
const ESC = '\u001b'

// ---- arguments -------------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const out = { sessionId: null, settings: [], version: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--version' || a === '-v') out.version = true
    else if (a === '--session-id') out.sessionId = argv[++i] ?? null
    else if (a.startsWith('--session-id=')) out.sessionId = a.slice('--session-id='.length)
    else if (a === '--settings') { const v = argv[++i]; if (v !== undefined) out.settings.push(v) }
    else if (a.startsWith('--settings=')) out.settings.push(a.slice('--settings='.length))
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
if (args.version) {
  process.stdout.write(`${VERSION} (Claude Code)\n`)
  process.exit(0)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const sessionId = args.sessionId && UUID.test(args.sessionId) ? args.sessionId : randomUUID()
const cwd = process.cwd()
const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')

/** Each --settings value: a JSON object inline, or the path of a file holding one. Unreadable ones count as {}. */
function loadSettings(values) {
  return values.map((value) => {
    try {
      const text = value.trim().startsWith('{') ? value : readFileSync(value, 'utf8')
      const parsed = JSON.parse(text)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch { return {} }
  })
}
const settings = loadSettings(args.settings)

// ---- where Claude Code keeps things ---------------------------------------------------------------------------------

/** Java's String.hashCode, as Claude Code uses for the suffix of a long project name. */
function stringHash(text) {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (hash << 5) - hash + text.charCodeAt(i) | 0
  return hash
}

/** Claude Code's directory name for a working folder under <configDir>/projects/. */
function projectDir(dir) {
  const name = dir.replace(/[^a-zA-Z0-9]/g, '-')
  return name.length <= 200 ? name : `${name.slice(0, 200)}-${Math.abs(stringHash(dir)).toString(36)}`
}

const transcript = join(configDir, 'projects', projectDir(cwd), `${sessionId}.jsonl`)
const sessionFile = join(configDir, 'sessions', `${process.pid}.json`)

function procStart() {
  const text = readFileSync('/proc/self/stat', 'utf8')
  return text.slice(text.lastIndexOf(') ') + 2).split(' ')[19]
}

function log(line) {
  const file = process.env.FAKE_CLAUDE_LOG
  if (!file) return
  try { appendFileSync(file, `${new Date().toISOString()} ${line}\n`) } catch { /* a trace is best effort */ }
}

let parentUuid = null
/** Appends one transcript row with the fields every Claude Code row carries. */
function record(row) {
  const full = {
    parentUuid, isSidechain: false, userType: 'external', cwd, sessionId, version: VERSION, gitBranch: '',
    ...row, uuid: randomUUID(), timestamp: new Date().toISOString(),
  }
  if (row.type !== 'system' || row.subtype !== 'turn_duration') parentUuid = full.uuid
  mkdirSync(dirname(transcript), { recursive: true, mode: 0o700 })
  appendFileSync(transcript, `${JSON.stringify(full)}\n`, { mode: 0o600 })
  log(`record ${row.type}${row.subtype ? `.${row.subtype}` : ''}`)
  return full
}

// ---- the screen ----------------------------------------------------------------------------------------------------

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')
const screen = (text) => process.stdout.write(text.replace(/\n/g, '\r\n'))

/** One OSC 7501 report of the root record (each report replaces the whole record). */
function report(state, extra = {}) {
  const fields = [`state=${state}`]
  if (extra.kind) fields.push(`kind=${extra.kind}`)
  fields.push(`app=${APP}`)
  if (extra.title) fields.push(`title=${b64(extra.title)}`)
  if (extra.msg) fields.push(`msg=${b64(extra.msg)}`)
  process.stdout.write(`${ESC}]7501;${fields.join(':')}${ESC}\\`)
  log(`report ${fields.join(':')}`)
}

// ---- hooks ---------------------------------------------------------------------------------------------------------

/** Whether a hook group's matcher takes this subject (a tool name, a SessionStart source). */
function matches(matcher, subject) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true
  if (subject === undefined) return true
  try { return new RegExp(`^(?:${matcher})$`).test(subject) } catch { return matcher === subject }
}

function hooksFor(event, subject) {
  const out = []
  for (const s of settings) {
    const groups = s?.hooks?.[event]
    if (!Array.isArray(groups)) continue
    for (const group of groups) {
      if (!matches(group?.matcher, subject)) continue
      for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
        if (hook?.type === 'command' && typeof hook.command === 'string') out.push(hook)
      }
    }
  }
  return out
}

const children = new Set()

/** Runs one command hook with the event on stdin: exec form when it has args (no shell), else `sh -c`. */
function runHook(hook, event, waitMs) {
  return new Promise((resolve) => {
    let child
    try {
      child = Array.isArray(hook.args)
        ? spawn(hook.command, hook.args.map(String), { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn('/bin/sh', ['-c', hook.command], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      log(`hook spawn failed: ${error?.message}`)
      return resolve({ code: null, stdout: '', stderr: '' })
    }
    children.add(child)
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d })
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d })
    const limit = typeof hook.timeout === 'number' && hook.timeout > 0 ? hook.timeout * 1000 : waitMs
    const timer = setTimeout(() => { log(`hook ${event.hook_event_name} timed out`); child.kill('SIGKILL') }, limit)
    child.on('error', (error) => log(`hook error: ${error?.message}`))
    child.on('close', (code) => {
      clearTimeout(timer)
      children.delete(child)
      log(`hook ${event.hook_event_name} exit=${code} stdout=${stdout.length}B`)
      resolve({ code, stdout, stderr })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(event))
  })
}

function baseEvent(name) {
  return {
    session_id: sessionId, transcript_path: transcript, cwd, permission_mode: 'default', hook_event_name: name,
    ...(turn ? { prompt_id: turn.promptId } : {}),
  }
}

/** A hook that only tells: every matching one runs, their output is not read. */
async function tell(name, fields = {}, subject) {
  const hooks = hooksFor(name, subject)
  await Promise.all(hooks.map((hook) => runHook(hook, { ...baseEvent(name), ...fields }, TOLD_WAIT_MS)))
}

/** A permission decision a hook printed, or null for none (empty, `{}`, anything else). Exit 2 is a deny. */
function decisionOf(result) {
  if (result.code === 2) return { behavior: 'deny', message: result.stderr.trim() || 'Denied by a hook.', interrupt: false }
  try {
    const out = JSON.parse(result.stdout.trim() || 'null')
    const decision = out?.hookSpecificOutput?.decision
    if (out?.hookSpecificOutput?.hookEventName !== 'PermissionRequest') return null
    if (decision?.behavior === 'allow') return { behavior: 'allow' }
    if (decision?.behavior === 'deny') return { behavior: 'deny', message: String(decision.message ?? 'Denied.'), interrupt: decision.interrupt === true }
  } catch { /* not a decision */ }
  return null
}

// ---- turns ---------------------------------------------------------------------------------------------------------

let turn = null            // { promptId, started, interrupted, n }
let dialog = null          // { answer(decision), typed }
let count = 0
const queued = []

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function assistant(messageId, block, stopReason = null) {
  return record({
    type: 'assistant', requestId: `req_fake_${messageId}`,
    message: {
      id: messageId, type: 'message', role: 'assistant', model: MODEL, content: [block],
      stop_reason: stopReason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    },
  })
}

function answerText(text) {
  const id = `msg_fake_${++count}`
  assistant(id, { type: 'text', text }, 'end_turn')
  screen(`\n● ${text}\n`)
}

/** Asks to run `command` with the Bash tool: the hooks and the screen's dialog race; the first answer wins. */
function ask(command, description, lagMs = 0) {
  return new Promise((resolve) => {
    let settled = false
    const answer = (decision) => {
      if (settled) return
      settled = true
      dialog = null
      log(`permission ${decision.behavior} via ${decision.via}`)
      resolve(decision)
    }
    dialog = { answer, typed: '' }
    screen(`\nBash command\n  ${command}\n  ${description}\nDo you want to proceed? (y/n) `)
    if (lagMs > 0) setTimeout(() => { if (!settled) report('blocked', { kind: 'permission', msg: `Bash command: ${command}` }) }, lagMs)
    else report('blocked', { kind: 'permission', msg: `Bash command: ${command}` })
    const event = {
      ...baseEvent('PermissionRequest'), tool_name: 'Bash', tool_input: { command, description },
      permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: command }], behavior: 'allow', destination: 'localSettings' }],
    }
    const hooks = hooksFor('PermissionRequest', 'Bash')
    void Promise.all(hooks.map((hook) => runHook(hook, event, PERMISSION_WAIT_MS))).then((results) => {
      for (const result of results) {
        const decision = decisionOf(result)
        if (decision) return answer({ ...decision, via: 'hook' })
      }
      if (!settled) log('no hook decision: the dialog stands')
    })
  })
}

/** Ends the open turn: completed (turn_duration, Stop hook, done) or interrupted (the stop mark, idle). */
async function endTurn(how) {
  const t = turn
  if (!t) return
  if (how === 'interrupted') {
    record({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: t.forTool ? '[Request interrupted by user for tool use]' : '[Request interrupted by user]' }] } })
    turn = null
    screen('\n  ⎿  Interrupted\n> ')
    report('idle')
  } else {
    record({ type: 'system', subtype: 'turn_duration', durationMs: Date.now() - t.started, isMeta: false, level: 'info' })
    await tell('Stop', { stop_hook_active: false, last_assistant_message: t.last ?? '', background_tasks: [], session_crons: [] })
    turn = null
    screen('\n> ')
    report('done')
  }
  const next = queued.shift()
  if (next !== undefined) void prompt(next)
}

/** Pauses inside a turn; false when the turn was interrupted meanwhile. */
async function step(ms = STEP_MS) {
  await sleep(ms)
  return turn !== null && !turn.interrupted
}

async function prompt(text) {
  turn = { promptId: randomUUID(), started: Date.now(), interrupted: false, forTool: false, last: null }
  screen(`${text}\n`)
  record({ type: 'user', message: { role: 'user', content: text }, permissionMode: 'default', promptId: turn.promptId, origin: { kind: 'human' } })
  report('working', { title: text.split('\n')[0].slice(0, 60) })
  await tell('UserPromptSubmit', { prompt: text })
  const say = /^say\s+([\s\S]+)$/.exec(text.trim())
  const run = /^(slow)?run\s+([\s\S]+)$/.exec(text.trim())
  const stream = /^stream\s+(\d{1,4})(?:\s+(\S+))?$/.exec(text.trim())
  if (!(await step())) return endTurn('interrupted')
  if (stream) {
    // the screen gets each line as it is "generated"; the transcript gets the whole block once, at its end
    const lines = Array.from({ length: Number(stream[1]) }, (_, i) => `${i + 1}. fake line ${i + 1} of the streamed answer`)
    if (STREAM_PLANT && lines.length >= 3) lines[2] += ` ${STREAM_PLANT}`
    lines.push(stream[2] ?? 'END')
    for (const [i, line] of lines.entries()) {
      screen(i === 0 ? `\n● ${line}\n` : `  ${line}\n`)
      if (!(await step(STREAM_MS))) return endTurn('interrupted')
    }
    const whole = lines.join('\n')
    assistant(`msg_fake_${++count}`, { type: 'text', text: whole }, 'end_turn')
    turn.last = whole
    return endTurn('completed')
  }
  if (say) {
    answerText(say[1])
    turn.last = say[1]
    return endTurn('completed')
  }
  if (!run) {
    const help = 'fake-claude knows three prompts: say <text>, run <command> and stream <n> [<word>].'
    answerText(help)
    turn.last = help
    return endTurn('completed')
  }
  const command = run[2].trim()
  const description = `Run ${command}`
  const id = `msg_fake_${++count}`
  const toolUseId = `toolu_fake_${count}`
  assistant(id, { type: 'text', text: `I will run ${command}.` })
  const asked = assistant(id, { type: 'tool_use', id: toolUseId, name: 'Bash', input: { command, description } }, 'tool_use')
  turn.forTool = true
  const decision = await ask(command, description, run[1] ? BLOCKED_LAG_MS : 0)
  if (!turn) return
  if (decision.behavior === 'allow') {
    report('working', { title: description })
    const out = `ran: ${command}`
    record({
      type: 'user', message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content: out, is_error: false }] },
      toolUseResult: { stdout: out, stderr: '', interrupted: false, isImage: false }, sourceToolAssistantUUID: asked.uuid,
    })
    screen(`\n  ⎿  ${out}\n`)
    if (!(await step())) return endTurn('interrupted')
    answerText(`Ran ${command}.`)
    turn.last = `Ran ${command}.`
    return endTurn('completed')
  }
  const out = `denied: ${decision.message}`
  record({
    type: 'user', message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content: out, is_error: true }] },
    toolUseResult: `Error: ${out}`, sourceToolAssistantUUID: asked.uuid,
  })
  screen(`\n  ⎿  ${out}\n`)
  if (decision.interrupt) return endTurn('interrupted')
  answerText('I did not run it.')
  turn.last = 'I did not run it.'
  return endTurn('completed')
}

// ---- input ---------------------------------------------------------------------------------------------------------

let draft = ''
let pasting = false
let pending = ''

function key(name) {
  if (dialog) {
    if (name === 'enter') {
      const typed = dialog.typed.trim().toLowerCase()
      if (typed === 'y' || typed === 'yes' || typed === '1') return dialog.answer({ behavior: 'allow', via: 'terminal' })
      if (typed === 'n' || typed === 'no' || typed === '3') {
        return dialog.answer({ behavior: 'deny', message: "The user doesn't want to proceed with this tool use.", interrupt: true, via: 'terminal' })
      }
      dialog.typed = ''
      return
    }
    if (name === 'esc' || name === 'ctrl+c') {
      return dialog.answer({ behavior: 'deny', message: "The user doesn't want to proceed with this tool use.", interrupt: true, via: 'terminal' })
    }
    return
  }
  if (name === 'enter') {
    const text = draft.replace(/\s+$/, '')
    draft = ''
    if (text.trim() === '') return
    if (turn) { queued.push(text); log('prompt queued behind the running turn'); return }
    void prompt(text)
    return
  }
  if (name === 'esc' || name === 'ctrl+c') {
    if (turn) { turn.interrupted = true; log('interrupt'); return }
    if (name === 'ctrl+c' && draft === '') return quit(0)
    draft = ''
    return
  }
  if (name === 'ctrl+d' && draft === '' && !turn) quit(0)
}

/** Raw bytes from the terminal: bracketed paste, Enter, Esc, ctrl keys; other CSI sequences are dropped. */
function onInput(chunk) {
  const s = pending + chunk.toString('utf8')
  pending = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === ESC) {
      const rest = s.slice(i)
      if (rest.startsWith(`${ESC}[200~`)) { pasting = true; i += 5; continue }
      if (rest.startsWith(`${ESC}[201~`)) { pasting = false; i += 5; continue }
      if (rest.length === 1) { key('esc'); continue }
      if (rest[1] === '[') {
        let j = i + 2
        while (j < s.length && !(s.charCodeAt(j) >= 0x40 && s.charCodeAt(j) <= 0x7e)) j++
        if (j >= s.length) { pending = rest; break }
        i = j
        continue
      }
      key('esc')
      continue
    }
    if (pasting) { draft += c === '\r' ? '\n' : c; continue }
    if (c === '\r' || c === '\n') { key('enter'); continue }
    if (c === '\u007f' || c === '\b') { draft = [...draft].slice(0, -1).join(''); continue }
    if (c === '\u0003') { key('ctrl+c'); continue }
    if (c === '\u0004') { key('ctrl+d'); continue }
    if (c >= ' ') {
      if (dialog) dialog.typed += c
      else draft += c
    }
  }
}

// ---- life ----------------------------------------------------------------------------------------------------------

let quitting = false
function quit(code) {
  if (quitting) return
  quitting = true
  for (const child of children) child.kill('SIGKILL')
  try { rmSync(sessionFile, { force: true }) } catch { /* gone already */ }
  try { process.stdout.write(`${ESC}[?2004l`) } catch { /* the terminal is gone */ }
  log(`exit ${code}`)
  process.exit(code)
}

for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(signal, () => quit(0))

mkdirSync(join(configDir, 'sessions'), { recursive: true, mode: 0o700 })
writeFileSync(sessionFile, JSON.stringify({
  pid: process.pid, sessionId, cwd, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli', procStart: procStart(),
}), { mode: 0o600 })
log(`start session=${sessionId} transcript=${existsSync(transcript) ? 'exists' : 'new'} settings=${settings.length}`)

if (process.stdin.isTTY) process.stdin.setRawMode(true)
process.stdin.on('data', onInput)
process.stdin.on('end', () => quit(0))
process.stdout.write(`${ESC}[?2004h`)
screen(`fake-claude ${VERSION} (Claude Code stand-in)\n> `)
report('idle')
void tell('SessionStart', { source: 'startup', model: MODEL }, 'startup')
