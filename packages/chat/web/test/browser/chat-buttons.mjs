#!/usr/bin/env node
// The chat page's own buttons, clicked in a headless Chromium against a running floor (WP I2). tests/e2e/chat-browser.sh
// runs it inside ~/.local/bin/runtime-test against a private floor whose one worker is a real Claude (haiku); it never
// runs against the live floor (it refuses port 3082).
//
//   node --experimental-transform-types chat-buttons.mjs --base http://127.0.0.1:<port> --worker <name> --out <dir>
//        --file <name of the file the approval step writes> [--sleep N]
//
// The browser is driven over the DevTools protocol on a pipe with packages/chat/e2e/page/cdp.ts (real mouse clicks,
// text typed as input). Every haiku turn is a prompt typed into the page's box; the run spends four of them, after the
// floor's brief:
//   1 Send: "run sleep N with Bash, then reply ONE": the page shows the prompt and the worker working;
//   2 Steer, while that turn runs: the pending line walks to agent-queued (Claude queued it), then delivered;
//   3 Queue a send while it still runs (Send reads Queue), then Cancel it before it is typed: the text comes back
//     into the empty box, and it never reaches the transcript;
//   4 the reply of step 1 appears;
//   5 Interrupt: a prompt whose answer is a long numbered list written with no tool (a foreground turn of a minute);
//     Interrupt asks first (Stop it / Keep going), Stop it, the line reads Stopped from the reader's stop mark (never
//     the 'ended' fallback: nothing was running), and the turn never reaches its closing word LATE;
//   6 a prompt that needs a Bash command that is not pre-allowed: the approval card shows, Allow is clicked, the
//     command ran (the file exists, checked by the shell) and the worker reports ready (the Ticket's end is the shell's).
// A screenshot is saved at each step into --out (NN-<step>.png), with report.json (every check, the states seen, the
// console). A step that fails is marked, screenshotted as NN-<step>-FAILED.png, and the run goes on to the next step
// when the worker's state allows it. Exit 0 only when every check held; 1 when one failed; 2 on a usage error.
//
// --only live (N3 spike): the worker's first turn is a long text answer ending in --word (default LIVEEND); the page
// is only watched, never typed into after --first. It checks that the live preview (#chat > .live-preview) shows text
// while the worker works and before any assistant turn holds the word, that the text grows, that it is read-only, and
// that it is gone once the transcript's turn landed; every 150 ms sample is kept in report.live.samples.
// N3b: --live-expect off (the worker has no floor.chat.live opt-in): the preview must never show while the answer
// streams, and the turn still lands. E2E_PLANT_TAIL (env, so it is never echoed): a piece of a fake token the worker
// draws; no sample of the preview may hold it, and one must hold [redacted].
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Page, findChromium, launchChromium } from '../../../e2e/page/cdp.ts'

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback
}
const base = arg('base')
const worker = arg('worker')
const out = arg('out')
const file = arg('file')
const sleepSeconds = Number(arg('sleep', '25'))
// --only interrupt: the worker's brief is itself the long command (tests/e2e/chat-browser.sh --only interrupt), and the
// run presses only Interrupt, Stop it and reads Stopped: one haiku turn, for a retry of that step alone.
const only = arg('only', '')
// --first TEXT (with --only interrupt): typed and sent from the page first, for a worker whose argv takes no brief
// (fake-claude, tests/e2e/chat-browser.sh --fake).
const first = arg('first', '')
// --word WORD (with --only live): the last line of the streamed answer; an assistant turn holding it means the turn landed.
const endWord = arg('word', 'LIVEEND')
const liveExpect = arg('live-expect', 'on')
const plantTail = process.env.E2E_PLANT_TAIL ?? ''
if (!base || !worker || !out || !file || !Number.isInteger(sleepSeconds) || !['', 'interrupt', 'live'].includes(only) || !['on', 'off'].includes(liveExpect)) {
  console.error('usage: chat-buttons.mjs --base URL --worker NAME --out DIR --file NAME [--sleep N] [--only interrupt|live] [--first TEXT] [--word WORD] [--live-expect on|off]')
  process.exit(2)
}
if (/:3082(\/|$)/.test(base)) {
  console.error('chat-buttons: refusing port 3082 (the live floor)')
  process.exit(2)
}
mkdirSync(out, { recursive: true })

const t0 = Date.now()
const ms = () => Date.now() - t0
const sleep = (n) => new Promise((r) => setTimeout(r, n))
const checks = []
const steps = []
const report = { base, worker, file, sleepSeconds, startedAt: new Date().toISOString(), checks, steps, states: {}, console: [] }
const log = (line) => console.log(`+${(ms() / 1000).toFixed(1)}s ${line}`)
const check = (ok, what, detail) => {
  checks.push({ ok, what, at: ms(), ...(ok ? {} : { detail }) })
  log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` ${JSON.stringify(detail).slice(0, 600)}`}`)
  return ok
}

// The prompts. Each is one haiku turn; the steer joins the running turn.
// The long command is `timeout N tail -f /dev/null` in the foreground, not `sleep N`: Claude Code (2.1.33x) blocks a
// standalone sleep ("Blocked: standalone sleep 25. To wait for a condition, use Monitor ...") and haiku then ran it in the
// background, which ends the turn at once (I2 run 1, 26 Nov 04:05).
const longCommand = (n) => `timeout ${n} tail -f /dev/null`
const PROMPT_SEND = `I2 browser proof, message 1. Use the Bash tool, in the foreground (not in the background), to run exactly this command: ${longCommand(sleepSeconds)}  `
  + '(it is pre-allowed; it waits and then exits 124, which is expected). When it has finished, reply with exactly the word ONE and nothing else.'
const PROMPT_STEER = 'I2 steer: after the word ONE, also write the word STEERED.'
const PROMPT_CANCEL = 'I2 queued send that the person cancels before it is typed (never sent).'
// The interrupted turn writes text and calls no tool (L1, 26 Nov): a Bash command can be put in the background by Claude
// Code or the model, and then the turn ends at once while OSC 7501 still says working (I2 run 1). A long numbered list
// keeps the one foreground turn streaming for well over 10 s; it ends with LATE, so a turn that was not stopped shows it.
// tests/e2e/chat-browser.sh --only interrupt gives the same task as the brief.
const LIST_LINES = 400
const PROMPT_INTERRUPT = `I2 browser proof, message 3. Use no tool for this message. Reply directly in the chat with a numbered list of ${LIST_LINES} `
  + `lines, numbered 1 to ${LIST_LINES}, one per line: the number, then a different short sentence of about ten words about an animal. `
  + `Write every line in full, never shorten or skip. After line ${LIST_LINES}, write the word LATE on a line of its own.`
const PROMPT_APPROVE = `I2 browser proof, message 4, the last one. Use the Bash tool to run exactly this command: echo i2 > ${file}  `
  + '(do not use the Write tool for it). Then call the orchestrator_report tool with state ready and summary: '
  + `ran echo i2 > ${file}. Do nothing else.`

const VIEW = `(() => {
  const q = (s, r = document) => Array.from(r.querySelectorAll(s))
  const one = (s) => document.querySelector(s)
  const header = one('#chat > .header')
  return {
    header: header?.textContent ?? '', status: header?.dataset.status ?? null,
    link: one('#chat > .connection')?.textContent ?? '',
    send: one('button.send')?.textContent ?? '', sendDisabled: one('button.send')?.disabled ?? null,
    steerDisabled: one('button.steer')?.disabled ?? null,
    interruptHidden: one('button.interrupt')?.hidden ?? null, interruptDisabled: one('button.interrupt')?.disabled ?? null,
    confirmHidden: one('span.confirm')?.hidden ?? null,
    stop: one('.stop-note')?.textContent ?? '', phase: one('.stop-note')?.dataset.phase ?? '',
    note: one('.composer .note')?.textContent ?? '', box: one('form.composer textarea')?.value ?? '',
    turns: q('#chat .turns > article.turn').map((a) => ({ cls: a.className, text: (a.textContent ?? '').slice(0, 400),
      prose: q('.prose', a).map((p) => (p.textContent ?? '').trim()).join(' | ').slice(0, 400),
      tail: q('.prose', a).map((p) => (p.textContent ?? '').trim()).join(' | ').slice(-200) })),
    approvals: q('#chat .approvals > article.approval').map((a) => ({ id: a.dataset.id ?? '', body: a.querySelector('pre.body')?.textContent ?? '',
      buttons: q('button', a).map((b) => b.className + (b.disabled ? ':disabled' : '')) })),
    pending: q('#chat .pending li.send').map((li) => ({ cls: li.className, mode: li.dataset.mode ?? null,
      label: li.querySelector('.state')?.textContent ?? '', text: li.querySelector('.text')?.textContent ?? '',
      buttons: q('button', li).map((b) => b.className) })),
    live: (() => { const l = one('#chat > .live-preview'); return l ? { hidden: l.hidden, text: l.querySelector('pre.live-text')?.textContent ?? '',
      at: l.dataset.at ?? '', editable: q('input, textarea, select, button, [contenteditable]', l).length + (l.isContentEditable ? 1 : 0) } : null })(),
  }
})()`

const executable = findChromium()
if (!executable) {
  console.error('chat-buttons: no chromium in /nix/store (and FF_E2E_CHROMIUM unset)')
  process.exit(1)
}
const profile = mkdtempSync(join(tmpdir(), 'i2-chromium-'))
const browser = await launchChromium({ executable, userDataDir: profile, width: 1100, height: 1300, logFile: join(out, 'chromium.log') })
report.browser = { executable, version: browser.version }
log(`browser ${browser.version}`)
const page = await Page.open(browser.cdp)
page.on((e) => {
  if (e.method === 'Runtime.exceptionThrown') report.console.push({ kind: 'exception', text: JSON.stringify(e.params).slice(0, 400) })
  if (e.method === 'Runtime.consoleAPICalled') {
    report.console.push({ kind: `console.${e.params.type}`, text: JSON.stringify(e.params.args?.map((a) => a.value ?? a.description)).slice(0, 400) })
  }
  if (e.method === 'Log.entryAdded') {
    const entry = e.params.entry ?? {}
    // the browser asks for /favicon.ico by itself; the floor's web server has none
    if (entry.level === 'error' && !/\/favicon\.ico$/.test(entry.url ?? '')) report.console.push({ kind: 'log.error', text: `${entry.text} ${entry.url ?? ''}` })
  }
})
await page.send('Page.enable')
await page.send('Runtime.enable')
await page.send('Log.enable')
await page.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 1300, deviceScaleFactor: 1, mobile: false })

const view = () => page.evaluate(VIEW)
let shotNo = 0
const shot = async (name) => {
  const path = join(out, `${String(shotNo++).padStart(2, '0')}-${name}.png`)
  try {
    const s = await page.screenshot(path)
    log(`screenshot ${path} (${s.width}x${s.height})`)
  } catch (error) {
    log(`screenshot ${path} failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  return path
}
async function until(pred, what, timeoutMs, everyMs = 150) {
  const end = Date.now() + timeoutMs
  let last
  for (;;) {
    last = await view()
    const got = pred(last)
    if (got) return last
    if (Date.now() > end) {
      const e = new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
      e.view = last
      throw e
    }
    await sleep(everyMs)
  }
}
/** Empties the box as a person would (select all, delete), so a typed prompt is the whole value. */
async function clearBox() {
  await page.evaluate(`(() => { const b = document.querySelector('form.composer textarea'); b.focus(); b.select(); return true })()`)
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
}
const working = (v) => v.status === 'working'
const settled = (v) => v.status && !['working', 'unknown'].includes(v.status)
const mine = (v, text) => v.pending.find((p) => p.text.includes(text.slice(0, 40)))
/** Records the pending states one item walks through, in order. */
const states = (key) => (report.states[key] ??= [])
const track = (v, key, text) => {
  const p = mine(v, text)
  const st = p ? p.cls.replace(/^send\s*/, '') : '(none)'
  const seen = states(key)
  if (seen.at(-1) !== st) seen.push(st)
  return p
}
/** Allows a card for the sleep command, which the recipe pre-allows: recorded, so a card there is a finding. */
async function allowUnexpected(v, step) {
  const card = v.approvals.find((a) => /tail -f|timeout/.test(a.body))
  if (!card) return false
  report.unexpectedCards = [...(report.unexpectedCards ?? []), { step, body: card.body }]
  log(`a card for a pre-allowed sleep appeared in ${step}; clicking Allow so the run goes on: ${JSON.stringify(card.body)}`)
  await page.click(`#chat .approvals > article.approval[data-id="${card.id}"] button.allow`)
  return true
}

async function step(name, fn) {
  const at = ms()
  log(`== ${name}`)
  try {
    await fn()
    steps.push({ name, ok: true, ms: ms() - at })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    check(false, `${name}: ${message}`, error?.view ?? null)
    steps.push({ name, ok: false, ms: ms() - at, error: message, view: error?.view ?? null })
    await shot(`${name}-FAILED`)
  }
}


/** The phases the interrupt line walks through after Stop it, in order (report.states.interrupt). */
const trackPhase = (v) => {
  const seen = states('interrupt')
  const phase = v.phase || '(none)'
  if (seen.at(-1) !== phase) seen.push(phase)
}
/** How long the worker has worked on the long answer when Interrupt is pressed: it is streaming by then. */
const INTERRUPT_AFTER_MS = 5_000

/**
 * Interrupt on a running turn: the confirm, Stop it, the line reads Stopped from the stop mark (the 'ended' fallback,
 * "nothing was running to stop", is a failure here), and the turn never answers LATE.
 */
async function interruptRunning() {
  let v = await until((x) => working(x) || x.approvals.length > 0, 'the worker working on the long answer', 60_000)
  if (await allowUnexpected(v, 'interrupt')) v = await until(working, 'working after the unexpected card', 30_000)
  const workingAt = ms()
  report.interrupt = { workingAt }
  // the model is streaming its list (or still thinking) by now; either way the turn is in the foreground
  await sleep(INTERRUPT_AFTER_MS)
  v = await view()
  if (!working(v)) throw Object.assign(new Error('the worker stopped working before Interrupt was pressed'), { view: v })
  report.interrupt.workingMsAtClick = ms() - workingAt
  await page.click('button.interrupt')
  v = await view()
  check(v.confirmHidden === false && v.interruptHidden === true, 'Interrupt asks first: Stop it / Keep going', { confirmHidden: v.confirmHidden, interruptHidden: v.interruptHidden })
  await shot('interrupt-confirm')
  await page.click('button.interrupt-confirm')
  report.interrupt.confirmedAt = ms()
  trackPhase(await view())
  await shot('interrupt-sent')
  v = await until((x) => { trackPhase(x); return x.phase === 'stopped' || x.phase === 'ended' }, 'the line reading Stopped (or the ended fallback)', 30_000, 100)
  report.interrupt.lineAt = ms()
  check(v.phase === 'stopped' && /Stopped/.test(v.stop), `the line reads "${v.stop}"`, { phase: v.phase, stop: v.stop })
  check(!states('interrupt').includes('ended'), `the line never took the 'ended' fallback: ${states('interrupt').join(' -> ')}`, states('interrupt'))
  v = await until(settled, 'the worker settled after the interrupt', 30_000)
  report.interrupt.settledStatus = v.status
  check(!v.turns.some((t) => t.cls.includes('assistant') && /\bLATE\b/.test(t.prose)), 'the interrupted turn never answered LATE', null)
  const listed = v.turns.filter((t) => t.cls.includes('assistant')).map((t) => t.prose).join('\n')
  report.interrupt.partialAnswer = listed.slice(0, 200)
  await shot('stopped')
}

/**
 * N3: the live preview while the long answer streams, then its clear once the turn landed. Samples every 150 ms: the
 * status, whether the preview shows, its length and last line, and whether an assistant turn holds the end word.
 */
async function liveRunning() {
  // the end word is the answer's last line: read the end of each turn's prose (prose keeps only its first 400 characters)
  const landed = (x) => x.turns.some((t) => t.cls.includes('assistant') && new RegExp(`\\b${endWord}\\b`).test(t.tail))
  const samples = []
  report.live = { endWord, samples }
  report.live.plant = plantTail ? { planted: true, seenInPreview: 0, redactedSamples: 0 } : { planted: false }
  const sample = (x) => {
    const text = x.live?.text ?? ''
    if (plantTail && text.includes(plantTail)) report.live.plant.seenInPreview += 1
    if (plantTail && text.includes('[redacted]')) report.live.plant.redactedSamples += 1
    samples.push({ at: ms(), status: x.status, shown: x.live ? !x.live.hidden : null, length: text.length,
      last: text.split('\n').at(-1)?.slice(0, 80) ?? '', landed: landed(x) })
  }
  let v = await until((x) => { sample(x); return x.live && !x.live.hidden && x.live.text.length > 0 }, 'the live preview showing text', 120_000, 150)
  report.live.firstShownAt = ms()
  check(working(v), `the preview shows while the worker works (status ${v.status})`, v.status)
  check(!landed(v), `no assistant turn holds ${endWord} yet: the transcript has not got the answer`, v.turns.at(-1))
  check(v.live.editable === 0, 'the preview is read-only: no input, button or contenteditable in it', v.live.editable)
  report.live.firstText = plantTail ? '(not kept: a token is planted)' : v.live.text.slice(0, 300)
  await shot('live-streaming')
  if (plantTail) {
    v = await until((x) => { sample(x); return landed(x) || (x.live && !x.live.hidden && x.live.text.includes('[redacted]')) }, 'the preview showing [redacted]', 60_000, 150)
    if (!landed(v)) await shot('live-redacted')
  }
  const firstLength = v.live.text.length
  v = await until((x) => { sample(x); return landed(x) || (x.live && !x.live.hidden && x.live.text.length > firstLength + 20) }, 'the preview growing', 60_000, 150)
  if (!landed(v)) {
    check(true, `the preview grew while the answer streamed: ${firstLength} -> ${v.live.text.length} characters`)
    await shot('live-grown')
  } else {
    check(false, 'the preview grew before the turn landed', { firstLength, samples: samples.slice(-5) })
  }
  v = await until((x) => { sample(x); return landed(x) }, `an assistant turn holding ${endWord} (the turn landed)`, 180_000, 150)
  report.live.landedAt = ms()
  await shot('landed')
  v = await until((x) => { sample(x); return !x.live || x.live.hidden }, 'the preview gone after the turn landed', 6_000, 100)
  report.live.clearedAt = ms()
  check(true, `the preview is gone ${report.live.clearedAt - report.live.landedAt} ms after the page first showed the landed turn`)
  // a text-only answer: once shown, the preview should not go blank while the worker works and the turn has not landed
  // (N3 run 2 on haiku: it did for 16 s once the answer outgrew the 40-row screen and its head line scrolled off)
  const blank = samples.filter((x) => x.at > report.live.firstShownAt && x.status === 'working' && !x.landed && x.shown === false)
  report.live.blankWhileWorking = blank.length
  check(blank.length <= 2, `the preview stayed on while the answer streamed: blank in ${blank.length} sample(s) of 150 ms (at most 2)`, blank.slice(0, 5))
  const both = samples.filter((x) => x.shown && x.landed).length
  report.live.overlapSamples = both
  check(both <= 1, `the preview and the landed turn were on the page together in ${both} sample(s) (at most 1: the server clears right after the event)`, both)
  const shownSamples = samples.filter((x) => x.shown)
  report.live.shownSamples = shownSamples.length
  report.live.distinctTexts = new Set(shownSamples.map((x) => `${x.length}:${x.last}`)).size
  if (plantTail) {
    check(report.live.plant.seenInPreview === 0, `the planted token never showed in the preview (${report.live.plant.seenInPreview} samples held it)`)
    check(report.live.plant.redactedSamples > 0, `the preview showed [redacted] where the token was drawn (${report.live.plant.redactedSamples} samples)`)
  }
  v = await until(settled, 'the worker settled after the answer', 60_000)
  report.live.settledStatus = v.status
  await sleep(1_500)
  v = await view()
  check(!v.live || v.live.hidden, 'the preview stays gone once the worker settled', v.live)
  await shot('settled')
}

/** N3b: no opt-in, so no preview: sampled every 150 ms from the first working state until the turn landed. */
async function liveAbsent() {
  const landed = (x) => x.turns.some((t) => t.cls.includes('assistant') && new RegExp(`\\b${endWord}\\b`).test(t.tail))
  const samples = []
  report.live = { endWord, expect: 'off', samples }
  const sample = (x) => {
    samples.push({ at: ms(), status: x.status, shown: x.live ? !x.live.hidden && x.live.text.length > 0 : null, landed: landed(x) })
  }
  const start = ms()
  // a few seconds into the stream, while the worker works and the transcript has none of the answer
  let v = await until((x) => { sample(x); return landed(x) || ms() - start > 5_000 }, 'five seconds of the streaming answer', 60_000, 150)
  check(working(v) && !landed(v), `five seconds in, the worker works (status ${v.status}) and no turn holds ${endWord}`, v.status)
  await shot('live-off-streaming')
  v = await until((x) => { sample(x); return landed(x) }, `an assistant turn holding ${endWord} (the turn landed)`, 180_000, 150)
  await shot('live-off-landed')
  const shown = samples.filter((x) => x.shown)
  report.live.shownSamples = shown.length
  report.live.workingSamples = samples.filter((x) => x.status === 'working').length
  check(shown.length === 0, `no live preview in any of ${samples.length} samples (${report.live.workingSamples} while working)`, shown.slice(0, 5))
  v = await until(settled, 'the worker settled after the answer', 60_000)
  report.live.settledStatus = v.status
}

let exitCode = 1
try {
  if (only === 'live') {
    await step('open-working', async () => {
      await page.send('Page.navigate', { url: `${base}/chat/${encodeURIComponent(worker)}` })
      if (first) {
        await until((x) => x.header.startsWith(worker) && !/loading/.test(x.header) && settled(x), 'the page rendered with the worker settled', 60_000)
        await clearBox()
        await page.type('form.composer textarea', first)
        await page.click('form.composer button.send')
      }
      const v = await until((x) => x.header.startsWith(worker) && !/loading/.test(x.header) && x.turns.length >= 1 && working(x),
        'the page rendered with the worker working on its first prompt', 120_000, 100)
      check(true, `the page renders ${worker}: "${v.header}", ${v.turns.length} turns`)
      await shot('open-working')
    })
    await step('live', liveExpect === 'off' ? liveAbsent : liveRunning)
  } else if (only === 'interrupt') {
    await step('open-working', async () => {
      await page.send('Page.navigate', { url: `${base}/chat/${encodeURIComponent(worker)}` })
      if (first) {
        await until((x) => x.header.startsWith(worker) && !/loading/.test(x.header) && settled(x), 'the page rendered with the worker settled', 60_000)
        await clearBox()
        await page.type('form.composer textarea', first)
        await page.click('form.composer button.send')
      }
      const v = await until((x) => x.header.startsWith(worker) && !/loading/.test(x.header) && x.turns.length >= 1 && (working(x) || x.approvals.length > 0),
        'the page rendered with the worker working on its first prompt', 120_000)
      check(true, `the page renders ${worker}: "${v.header}", ${v.turns.length} turns`)
      await shot('open-working')
    })
    await step('interrupt', interruptRunning)
  } else {
    await step('open', async () => {
      await page.send('Page.navigate', { url: `${base}/chat/${encodeURIComponent(worker)}` })
      const v = await until((x) => x.header.startsWith(worker) && !/loading/.test(x.header) && x.turns.length >= 2 && settled(x),
        'the page rendered with the brief answered and the worker settled', 120_000)
      check(true, `the page renders ${worker}: "${v.header}", ${v.turns.length} turns`)
      check(v.send === 'Send' && v.sendDisabled === false, 'an idle worker: the button reads Send', v.send)
      await shot('open')
    })

    await step('send', async () => {
      await clearBox()
      await page.type('form.composer textarea', PROMPT_SEND)
      await page.click('form.composer button.send')
      let v = await until((x) => x.turns.some((t) => t.cls.includes('user') && t.text.includes('message 1')), 'the sent prompt as a user turn', 30_000)
      check(true, 'Send: the typed prompt shows as a user turn')
      check(v.box === '', 'the box is empty once the floor took the send', v.box)
      v = await until((x) => working(x) || x.approvals.length > 0, 'the worker working on it', 30_000)
      if (await allowUnexpected(v, 'send')) v = await until(working, 'working after the unexpected card', 30_000)
      check(working(v), 'the worker is working on message 1', v.status)
      await shot('send-working')
    })

    await step('steer', async () => {
      let v = await view()
      if (!working(v)) throw Object.assign(new Error('the worker is not working, so there is no running turn to steer'), { view: v })
      check(v.steerDisabled === false, 'Steer is on while the worker works', v.steerDisabled)
      await page.type('form.composer textarea', PROMPT_STEER)
      await page.click('form.composer button.steer')
      v = await until((x) => { track(x, 'steer', PROMPT_STEER); return states('steer').includes('agent-queued') || states('steer').includes('delivered') },
        'the steer item agent-queued (or delivered)', 30_000, 100)
      const item = mine(v, PROMPT_STEER)
      check(item?.mode === 'steer', 'the item is marked steer', item)
      check(states('steer').includes('agent-queued'), 'the steer item shows agent-queued (Claude queued it into the running turn)', states('steer'))
      await shot('steer-agent-queued')
    })

    await step('queue-cancel', async () => {
      let v = await view()
      track(v, 'steer', PROMPT_STEER)
      if (!working(v)) throw Object.assign(new Error('the worker is no longer working, so a send would be typed at once'), { view: v })
      check(v.send === 'Queue', 'while the worker works the Send button reads Queue', v.send)
      await page.type('form.composer textarea', PROMPT_CANCEL)
      await page.click('form.composer button.send')
      v = await until((x) => { track(x, 'steer', PROMPT_STEER); track(x, 'cancel', PROMPT_CANCEL); return mine(x, PROMPT_CANCEL)?.cls === 'send queued' && x.box === '' },
        'the queued item, with the box emptied', 15_000, 100)
      const item = mine(v, PROMPT_CANCEL)
      check(item.buttons.includes('act cancel'), 'the queued item offers Cancel', item.buttons)
      await shot('queued')
      await page.click('#chat .pending li.send.queued button.act.cancel')
      v = await until((x) => { track(x, 'steer', PROMPT_STEER); track(x, 'cancel', PROMPT_CANCEL); return !mine(x, PROMPT_CANCEL) && x.box !== '' },
        'the cancelled item gone and its text back in the box', 15_000, 100)
      check(v.box === PROMPT_CANCEL, 'Cancel puts the text back into the empty box', v.box)
      check(/^Cancelled/.test(v.note), `the note says so: "${v.note}"`, v.note)
      check(working(v), 'the worker still works (the item was taken back before it could be typed)', v.status)
      await shot('cancelled')
    })

    await step('steer-delivered-and-reply', async () => {
      const v = await until((x) => {
        track(x, 'steer', PROMPT_STEER)
        track(x, 'cancel', PROMPT_CANCEL)
        if (!working(x) && x.approvals.length > 0) return false
        return settled(x) && x.turns.some((t) => t.cls.includes('assistant') && /\bONE\b/.test(t.prose))
      }, 'the reply ONE and the worker settled', (sleepSeconds + 90) * 1000, 150)
      track(v, 'steer', PROMPT_STEER)
      check(states('steer').includes('delivered'), 'the steer item reached delivered', states('steer'))
      const ai = states('steer').indexOf('agent-queued')
      const di = states('steer').indexOf('delivered')
      check(ai >= 0 && di > ai, 'agent-queued came before delivered', states('steer'))
      const reply = v.turns.filter((t) => t.cls.includes('assistant') && /\bONE\b/.test(t.prose)).at(-1)
      check(!!reply, `the reply appears: "${(reply?.prose ?? '').slice(0, 120)}"`, v.turns.at(-1))
      report.steeredWord = /STEERED/.test(v.turns.filter((t) => t.cls.includes('assistant')).map((t) => t.prose).join('\n'))
      log(`the word STEERED is ${report.steeredWord ? '' : 'NOT '}in the turns (the steer was ${report.steeredWord ? 'followed' : 'not followed'} by the model)`)
      check(!v.turns.some((t) => t.text.includes(PROMPT_CANCEL.slice(0, 40))), 'the cancelled text never reached the conversation', null)
      await shot('reply')
    })

    await step('interrupt', async () => {
      await clearBox()
      await page.type('form.composer textarea', PROMPT_INTERRUPT)
      await page.click('form.composer button.send')
      await interruptRunning()
    })

    await step('approve', async () => {
      let v = await view()
      await clearBox()
      await page.type('form.composer textarea', PROMPT_APPROVE)
      await page.click('form.composer button.send')
      v = await until((x) => x.approvals.some((a) => a.body.includes(file)), `an approval card for echo i2 > ${file}`, 60_000)
      const card = v.approvals.find((a) => a.body.includes(file))
      check(card.buttons.includes('allow') && card.buttons.includes('deny'), `the card offers Allow and Deny: ${JSON.stringify(card.body)}`, card)
      check(v.status === 'blocked', 'the worker is blocked on it', v.status)
      await shot('approval-card')
      await page.click(`#chat .approvals > article.approval[data-id="${card.id}"] button.allow`)
      v = await until((x) => x.approvals.length === 0, 'the card gone after Allow', 30_000)
      check(true, 'Allow: the card is gone')
      v = await until((x) => ['closed', 'gone'].includes(x.status ?? '') || (settled(x) && x.turns.some((t) => /report/i.test(t.text) && /ran echo/.test(t.text))),
        'the worker ended, or settled with its report in the turns', 90_000)
      report.finalStatus = v.status
      check(true, `the worker ran the report; the page reads "${v.header}"`)
      await sleep(1_000)
      await shot('allowed-reported')
    })
  }

  report.problems = report.console.filter((c) => c.kind === 'exception' || c.kind === 'log.error')
  check(report.problems.length === 0, 'no page exception or error log (but /favicon.ico)', report.problems)
  exitCode = checks.every((c) => c.ok) ? 0 : 1
} catch (error) {
  check(false, `run: ${error instanceof Error ? error.message : String(error)}`, null)
} finally {
  report.endedAt = new Date().toISOString()
  report.ok = exitCode === 0
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2))
  await browser.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
  const failed = checks.filter((c) => !c.ok).length
  log(`chat-buttons: ${checks.length - failed}/${checks.length} checks ok; steps ${steps.map((s) => `${s.name}:${s.ok ? 'ok' : 'FAILED'}`).join(' ')}`)
}
process.exit(exitCode)
