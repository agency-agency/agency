#!/usr/bin/env node
// smoke.mjs: LineHc and chat-status against a real, private hc core. Run it ONLY inside tools/hc-sandbox.sh, which sets
// HC_SANDBOX_ROOT and HC_SOCKET (LineHc refuses to start otherwise):
//
//   hc-sandbox.sh -- node packages/chat/line-hc/test/smoke.mjs
//
// It runs server.status and one events.subscribe snapshot (plan P3 C4), then drives a throwaway OSC 7501 worker
// through idle, working, blocked, working, done, seen and kill, feeding every event to a StatusModel, and checks the
// real Terminal record against chat-model's HcTerminalLike (C0 checked it against the schema only). Node 24 runs the
// .ts sources directly (type stripping). Exit 0 when every check passed, 1 when one failed, 2 when it refused.
import { LineHc } from '../src/index.ts'
import { markSeen, StatusModel, toWorkerCard } from '@factory-floor/chat-status'

if (!process.env.HC_SANDBOX_ROOT || !process.env.HC_SOCKET) {
  console.error('smoke: refusing: run me through tools/hc-sandbox.sh (HC_SANDBOX_ROOT and HC_SOCKET unset)')
  process.exit(2)
}

const T0 = Date.now()
const ms = () => Date.now() - T0
let failed = 0
const check = (ok, what, detail) => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
  return ok
}
const until = async (pred, what, timeout = 15_000) => {
  const end = Date.now() + timeout
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const SH = '/run/current-system/sw/bin/sh'
// A worker that speaks only OSC 7501: idle; a line -> working, then blocked (permission); the answer -> working, done.
const WORKER = String.raw`
esc=$(printf '\033'); osc() { printf '%s]7501;%s%s\\' "$esc" "$1" "$esc"; }
osc "state=idle:app=ff-smoke"
while IFS= read -r line; do
  osc "state=working:progress=10"
  sleep 0.3
  osc "state=blocked:kind=permission:msg=$(printf %s 'smoke: allow it?' | base64 | tr -d '\n')"
  IFS= read -r answer || exit 0
  osc "state=working:progress=60"
  sleep 0.3
  osc "state=done"
done`

const hc = new LineHc({ socket: process.env.HC_SOCKET, onLog: (m, e) => console.log(`  log: ${m}${e ? ` ${e}` : ''}`) })
const model = new StatusModel()
const told = []
const changes = []
const snapshots = []
const lost = []
let unsubscribe = () => {}

try {
  // 1. server.status
  const status = await hc.call('server.status')
  check(status?.version === '0.1.22', 'server.status answers over the plain transport (0.1.22)', { version: status?.version, live: status?.live, pid: status?.pid })
  check(hc.hello?.generation === 1 && hc.hello?.framed === false, 'hello: generation 1, not framed', { generation: hc.hello?.generation, framed: hc.hello?.framed, methods: hc.hello?.methods?.length })

  // 2. one subscribe snapshot, then events into the status model
  const feed = (list) => {
    for (const change of list) {
      changes.push(change)
      if (change.type === 'status') told.push(change.shown)
    }
  }
  unsubscribe = hc.subscribe({
    snapshot: (terminals, seq) => {
      snapshots.push({ terminals: terminals.length, seq })
      feed(model.seed(terminals, seq))
    },
    event: (event) => feed(model.apply(event)),
    lost: (why) => lost.push(why),
  })
  await until(() => snapshots.length === 1, 'the subscribe snapshot')
  check(snapshots[0].terminals === 0 && typeof snapshots[0].seq === 'number', 'events.subscribe: a snapshot (empty core)', snapshots[0])

  // 3. a definite hc error: kind, never uncertain
  try {
    await hc.call('terminal.get', { terminal: 't99' })
    check(false, 'terminal.get t99 -> not_found')
  } catch (error) {
    check(error.kind === 'not_found' && error.uncertain === false, 'terminal.get t99 -> not_found, uncertain false', { kind: error.kind, uncertain: error.uncertain })
  }

  // 4. a throwaway 7501 worker, followed through the status model
  const run = await hc.call('terminal.run', { argv: [SH, '-c', WORKER], name: 'smoke-w', cwd: process.env.HC_SANDBOX_ROOT, labels: { 'floor.smoke': '1' }, caller: 'floor:chat', size: { cols: 100, rows: 30 } })
  const A = run.address
  check(/^t\d+$/.test(A) && run.state === 'live', 'terminal.run: a live terminal', { address: A, state: run.state })
  await until(() => model.get(A) && toWorkerCard(model.get(A)).status === 'idle', 'the worker to report idle')

  // the real record against HcTerminalLike (field names only; the worker is synthetic)
  const rec = await hc.call('terminal.get', { terminal: A })
  const keys = Object.keys(rec).sort()
  check(typeof rec.address === 'string' && typeof rec.cwd === 'string' && Array.isArray(rec.argv) && typeof rec.state === 'string' && typeof rec.labels === 'object',
    'real Terminal record has the required HcTerminalLike fields (address, cwd, argv, state, labels)', keys)
  check(!('id' in rec) && !('finished' in rec), 'real Terminal record has no `id` and no `finished` object (C0 corrections 1 and 2)')
  check(typeof rec.turn === 'number' && rec.status?.state === 'idle' && rec.status?.app === 'ff-smoke' && rec.reported === true, 'record: turn, status {state, app}, reported', { turn: rec.turn, status: rec.status, reported: rec.reported })

  await hc.call('terminal.send', { terminal: A, text: 'go', if: 'idle', caller: 'floor:chat' })
  await until(() => toWorkerCard(model.get(A)).status === 'blocked', 'blocked')
  const blocked = toWorkerCard(model.get(A))
  check(blocked.blockedKind === 'permission' && blocked.msg === 'smoke: allow it?' && blocked.turn === 1 && blocked.harness === 'ff-smoke',
    'card while blocked: kind permission, msg decoded, turn 1, harness from the first report\'s app',
    { blockedKind: blocked.blockedKind, msg: blocked.msg, turn: blocked.turn, harness: blocked.harness ?? null })

  await hc.call('terminal.send', { terminal: A, text: 'yes', force: true, caller: 'floor:chat' })
  await until(() => toWorkerCard(model.get(A)).status === 'done', 'done')
  const done = toWorkerCard(model.get(A))
  check(done.turn === 2 && done.unseen === true && done.seenTurn === null, 'card at done: turn 2, unseen, no seen label', { turn: done.turn, unseen: done.unseen })

  // 5. mark it seen: the label write goes through hc, and the labels event turns done into idle
  const write = markSeen(model.get(A))
  check(write?.params?.labels?.['herdr.seen'] === '2', 'markSeen: herdr.seen = 2', write)
  await hc.call(write.method, write.params)
  await until(() => toWorkerCard(model.get(A)).status === 'idle', 'idle after the seen label')
  check(toWorkerCard(model.get(A)).seenTurn === 2, 'card after the look: idle, seenTurn 2')

  // 6. kill: closed, finished not exited; the record says why
  await hc.call('terminal.kill', { terminal: A })
  await until(() => toWorkerCard(model.get(A)).status === 'closed', 'closed')
  const fin = changes.find((change) => change.type === 'finished')
  check(fin?.exited === false && fin?.reason === 'killed', 'finished: reason killed, exited false', fin)
  const dead = await hc.call('terminal.get', { terminal: A })
  check(dead.state === 'finished' && dead.reason === 'killed' && dead.exit_code === null && typeof dead.finished_ms === 'number', 'finished record: state, reason, exit_code, finished_ms at top level',
    { state: dead.state, reason: dead.reason, exit_code: dead.exit_code, signal: dead.signal })
  await hc.call('terminal.rm', { terminal: A })
  await until(() => !model.get(A), 'removed')

  // the whole shown sequence, in order (an `unknown` may sit between done-seen and closed: the exit clears the status)
  const want = ['idle', 'working', 'blocked', 'working', 'done', 'idle', 'closed']
  const seen = told.filter((word, i) => word !== 'unknown' || i === 0)
  check(JSON.stringify(seen.slice(-want.length)) === JSON.stringify(want), 'shown sequence idle, working, blocked, working, done, idle, closed', told)
  check(lost.length === 0, 'the subscription never dropped', lost)
} catch (error) {
  check(false, 'smoke aborted', String(error?.stack ?? error))
} finally {
  unsubscribe()
  hc.close()
}

console.log(`\nsmoke: ${failed === 0 ? 'all passed' : `${failed} failed`} in ${ms()} ms (status changes told: ${told.length}, events applied seq ${model.seq})`)
process.exit(failed === 0 ? 0 : 1)
