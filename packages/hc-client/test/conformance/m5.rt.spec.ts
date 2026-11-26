// Derived from herdrdev/herdr-core@v0.1.22 (Apache-2.0), crates/herdr-core/tests/m5.rs
// Changed: vitest against a private core of the pinned binary (session.ts); `hc wait` in the background is terminal.wait on the floor's framed client (calls run side by side), with the same caller as the sends; every upstream case kept.
/**
 * terminal.wait as the floor's executor relies on it: it ends when work stops and names the exact
 * word, returns at once on what is not working, treats a silent program as working until it
 * exits, takes a timeout as a check-in, and follows the turn a send started even after it ended.
 */
import { describe, expect, it } from 'vitest'
import type { WaitResult } from '../../src/hc-api.generated.ts'
import { type Session, sessions, sleep, waitUntil } from './session.ts'

const open = sessions()
/** no quiet wait (no person types here), and send watches 1.5 s for work to start */
const session = () => open({ HC_QUIET_MS: '0', HC_STARTED_MS: '1500' })

const state = (s: Session, t: string) => s.state(t)

/** A wait started now, beside the test's other calls; await `.result` for its answer. */
async function waitBg(s: Session, t: string, params: { output?: string } = {}): Promise<{ result: Promise<WaitResult>; finished: () => boolean }> {
  let done = false
  const result = s.wait(t, { timeout: 10, ...params }).finally(() => {
    done = true
  })
  // let it subscribe
  await sleep(300)
  return { result, finished: () => done }
}

describe('m5: wait', () => {
  it('wait ends when work stops and says the exact word', async () => {
    const s = await session()
    const t = await s.agent('r state=working; w a; r state=done:msg=b2s=; sleep 100')
    await waitUntil('working', async () => (await state(s, t)) === 'working')
    const waiting = await waitBg(s, t)
    s.touch('a')
    const r = await waiting.result
    expect([r.ended, r.reason]).toEqual([true, 'status'])
    expect([r.status, r.turn]).toEqual(['done', 1])
  })

  it('a wait on what is not working returns at once, and a timeout is a check-in', async () => {
    const s = await session()
    const t = await s.agent('r state=done; w go; r state=working; sleep 100')
    await waitUntil('done', async () => (await state(s, t)) === 'done')
    const started = Date.now()
    let r = await s.wait(t, { timeout: 5 })
    expect(Date.now() - started, 'it already stopped working').toBeLessThan(2000)
    expect([r.ended, r.reason, r.status]).toEqual([true, 'status', 'done'])

    s.touch('go')
    await waitUntil('working', async () => (await state(s, t)) === 'working')
    r = await s.wait(t, { timeout: 0.5 })
    expect([r.ended, r.reason, r.status]).toEqual([false, 'timeout', 'working'])
  })

  it('an error ends an output wait too', async () => {
    const s = await session()
    const t = await s.agent('r state=working; w a; r state=error; sleep 100')
    await waitUntil('working', async () => (await state(s, t)) === 'working')
    const waiting = await waitBg(s, t, { output: 'never printed' })
    s.touch('a')
    const r = await waiting.result
    expect([r.ended, r.reason, r.status]).toEqual([true, 'status', 'error'])
  })

  it('a quick flicker is not missed', async () => {
    const s = await session()
    const t = await s.agent('r state=working; w a; r state=blocked:kind=permission; r state=working; sleep 100')
    await waitUntil('working', async () => (await state(s, t)) === 'working')
    const waiting = await waitBg(s, t)
    s.touch('a')
    expect((await waiting.result).status).toBe('blocked')
  })

  it('a program that never reports status is working until it exits', async () => {
    const s = await session()
    const t = await s.agent('w a; exit 4')
    const waiting = await waitBg(s, t)
    await sleep(500)
    expect(waiting.finished(), "no status is not 'not working'").toBe(false)
    s.touch('a')
    const r = await waiting.result
    expect([r.reason, r.exit_code]).toEqual(['exit', 4])
  })

  it('a working program that exits ends the wait with exit', async () => {
    const s = await session()
    const t = await s.agent('r state=working; w a; exit 4')
    await waitUntil('working', async () => (await state(s, t)) === 'working')
    const waiting = await waitBg(s, t)
    expect(waiting.finished(), 'still working').toBe(false)
    s.touch('a')
    const r = await waiting.result
    expect([r.reason, r.exit_code]).toEqual(['exit', 4])
  })

  it('exits and output end waits', async () => {
    const s = await session()
    const t = await s.agent('r state=working; echo READY-early; w a; r state=idle; w a2; echo READY-now; w b; exit 4')
    await waitUntil('early output', async () => (await s.api.call('terminal.read', { terminal: t })).text.includes('READY-early'))
    let waiting = await waitBg(s, t, { output: 'READY' })
    s.touch('a')
    await waitUntil('idle', async () => (await state(s, t)) === 'idle')
    await sleep(200)
    s.touch('a2')
    let r = await waiting.result
    expect(r.reason, 'not output from before the wait, and not going idle').toBe('output')

    waiting = await waitBg(s, t, { output: 'never printed' })
    s.touch('b')
    r = await waiting.result
    expect([r.reason, r.exit_code]).toEqual(['exit', 4])
    // nothing can change any more: a wait on a finished terminal returns at once
    expect((await s.wait(t)).reason).toBe('exit')
  })

  it('a wait after send catches the turn even if it already ended', async () => {
    const s = await session()
    const t = await s.agent('stty -echo; r state=idle; while read -r l; do r state=working; r state=done; done')
    await waitUntil('idle', async () => (await state(s, t)) === 'idle')
    await s.send(t, 'go')
    await waitUntil('turn over', async () => (await s.get(t)).turn === 1)
    const started = Date.now()
    const r = await s.wait(t, { timeout: 5 })
    expect([r.ended, r.status, r.turn]).toEqual([true, 'done', 1])
    expect(Date.now() - started).toBeLessThan(2000)
    // still not working: asking again gets the same answer at once
    expect((await s.wait(t, { timeout: 5 })).status).toBe('done')

    const again = await s.send(t, 'again', { wait: true })
    expect([again.started, again.wait?.status, again.wait?.turn]).toEqual([true, 'done', 2])
  })

  it('a retry after a timeout still waits for the sent turn', async () => {
    const s = await session()
    const t = await s.agent('stty -echo; r state=idle; read -r l; r state=working; w a; r state=done; r state=working; sleep 100')
    await waitUntil('idle', async () => (await state(s, t)) === 'idle')
    await s.send(t, 'task')
    let r = await s.wait(t, { timeout: 0.05 })
    expect(r.reason).toBe('timeout')
    // the sent turn ends, and new work starts
    s.touch('a')
    await waitUntil('next turn', async () => {
      const got = await s.get(t)
      return got.turn === 1 && (got.status as { state?: string } | null)?.state === 'working'
    })
    r = await s.wait(t, { timeout: 2 })
    expect([r.ended, r.turn], JSON.stringify(r)).toEqual([true, 1])
  })

  it('a send that did not start work is never reported finished', async () => {
    const s = await session()
    const t = await s.agent('stty -echo; r state=idle; read -r l; w go; r state=working; r state=done; sleep 100')
    await waitUntil('idle', async () => (await state(s, t)) === 'idle')
    const r = await s.send(t, 'task', { wait: true, timeout: 10 })
    expect(r.started).toBe(false)
    expect([r.wait?.ended, r.wait?.reason, r.wait?.status]).toEqual([false, 'not_started', 'idle'])
    // only slow: a plain wait still follows that send's turn instead of trusting "idle"
    const waiting = await waitBg(s, t)
    s.touch('go')
    const w = await waiting.result
    expect([w.ended, w.status, w.turn]).toEqual([true, 'done', 1])
  })
})
