// Derived from herdrdev/herdr-core@v0.1.22 (Apache-2.0), crates/herdr-core/tests/m4.rs
// Changed: vitest against a private core of the pinned binary (session.ts); sends, keys and interrupts go through HcConnection with one caller (the CLI as well where upstream asserts its exit codes); a person types through an attached viewer of the floor's client; an abandoned CLI send is a closed connection, $/cancelRequest is the client's AbortSignal; heavy-load, restart, config and half-close cases left out (listed at the end).
/**
 * Typing into a terminal as the floor does: settle before the first send, paste and submit, say
 * whether work started, refuse a blocked program or a wrong status word atomically, wait for a
 * person's draft, never type an abandoned or cancelled send, keys in the program's own modes, and
 * an interrupt that reports what it saw.
 */
import { describe, expect, it } from 'vitest'
import { HcReplyError } from '../../src/errors.ts'
import { attachViewer } from './framed.ts'
import { BYTES, type Session, sessions, sleep, waitUntil } from './session.ts'

const open = sessions()
/** a person's 3 s quiet is 600 ms here, and send watches 1.5 s for work to start */
const session = (env: Record<string, string> = {}) => open({ HC_QUIET_MS: '600', HC_STARTED_MS: '1500', ...env })

const shows = (s: Session, t: string, needle: string) => waitUntil(`${JSON.stringify(needle)} in ${t}`, async () => (await s.text(t)).includes(needle))

/** the hc error a call was refused with */
async function refused(call: Promise<unknown>): Promise<HcReplyError> {
  const error = await call.then(() => null, (e: unknown) => e)
  expect(error).toBeInstanceOf(HcReplyError)
  return error as HcReplyError
}

describe('m4: send, keys, interrupt', () => {
  it('a send into a starting agent waits for its screen to settle', async () => {
    const s = await session({ HC_SETTLE_MS: '800' })
    // like Pi: it reports at once, then keeps setting up and loses what is typed meanwhile
    const t = await s.run(['bash', '-c', "stty -echo; printf '\\033]7501;state=idle\\033\\\\'; for i in 1 2 3 4 5 6; do echo booting; sleep 0.1; while read -r -t 0.01 l; do :; done; done; while read -r l; do echo \"got:$l\"; done"])
    await waitUntil('reported', async () => (await s.get(t)).reported === true)
    await s.send(t, 'hello')
    await shows(s, t, 'got:hello')
  })

  it('an immediate send waits even before the first output', async () => {
    const s = await session({ HC_SETTLE_MS: '800' })
    const t = await s.agent('sleep 0.4; stty -echo; while read -r -t 0.01 l; do :; done; r state=idle; while read -r l; do echo got:$l; r state=working; r state=done; done')
    const sent = await s.send(t, 'hello')
    expect(sent.started).toBe(true)
    await shows(s, t, 'got:hello')
  })

  it('a send refuses a starting program that never settles', async () => {
    const s = await session({ HC_SETTLE_MS: '800' })
    const t = await s.agent('stty -echo; while :; do echo booting; sleep 0.1; done')
    await shows(s, t, 'booting')
    const error = await refused(s.send(t, 'hello'))
    expect(error.kind).toBe('unavailable')
    expect(error.hint).toContain('nothing was typed')
  })

  it('send pastes, submits and reports whether work started', async () => {
    const s = await session()
    const agent = await s.agent("printf '\\033[?2004h'; stty -echo; r state=idle; while read -r l; do r state=working; printf '%s' \"$l\" | od -An -c | tr -d ' \\n'; echo; r state=done; done")
    await waitUntil('idle', async () => (await s.state(agent)) === 'idle')
    const r = await s.send(agent, 'hello-world')
    expect([r.status, r.turn, r.started]).toEqual(['idle', 0, true])
    await shows(s, agent, '033[200~hello-world033[201~')
    await waitUntil('turn 1', async () => (await s.get(agent)).turn === 1)

    // reports status but never starts working: false; never reports: unknown (null)
    const lazy = await s.agent('stty -echo; r state=idle; while read -r l; do echo got; done')
    await waitUntil('idle', async () => (await s.state(lazy)) === 'idle')
    expect((await s.send(lazy, 'x')).started).toBe(false)
    const silent = await s.run(['cat'])
    expect((await s.send(silent, 'x')).started).toBeNull()
  })

  it('a bad timeout is refused before anything is typed', async () => {
    const s = await session()
    const t = await s.agent('stty -echo; r state=idle; while read -r l; do echo "got:$l"; done')
    await waitUntil('idle', async () => (await s.state(t)) === 'idle')
    for (const bad of ['--timeout=-1', '--timeout=inf', '--timeout=nan']) {
      const { code, error } = await s.err(['send', t, 'hello', '--wait', bad])
      expect([code, error.error.kind], bad).toEqual([2, 'usage'])
      expect((await s.err(['interrupt', t, bad])).code).toBe(2)
    }
    // through the API too, where nothing stops a negative number earlier
    expect((await refused(s.send(t, 'hello', { wait: true, timeout: -1 }))).kind).toBe('invalid_params')
    expect((await refused(s.api.call('terminal.interrupt', { terminal: t, timeout: -1 }))).kind).toBe('invalid_params')
    await s.send(t, 'after')
    await shows(s, t, 'got:after')
    expect(await s.text(t), 'nothing typed for a refused send').not.toContain('got:hello')
  })

  it('send refuses a blocked program and checks status atomically', async () => {
    const s = await session()
    const agent = await s.agent('r state=blocked:kind=permission; stty -echo; read -r l; echo answered:$l; r state=idle; sleep 100')
    await waitUntil('blocked', async () => (await s.state(agent)) === 'blocked')
    const { code, error } = await s.err(['send', agent, 'y'])
    expect([code, error.error.kind]).toEqual([9, 'blocked'])
    expect(error.error.message).toContain('permission')
    const api = await refused(s.send(agent, 'y'))
    expect([api.kind, api.uncertain]).toEqual(['blocked', false])
    await s.send(agent, 'y', { force: true })
    await shows(s, agent, 'answered:y')

    await waitUntil('idle', async () => (await s.state(agent)) === 'idle')
    const mismatch = await s.err(['send', '--if', 'working', agent, 'nope'])
    expect([mismatch.code, mismatch.error.error.kind]).toEqual([10, 'status_mismatch'])
    expect((await refused(s.send(agent, 'nope', { if: 'working' }))).kind).toBe('status_mismatch')
    expect(await s.text(agent)).not.toContain('nope')
  })

  it('agents wait for a person to pause', async () => {
    const s = await session()
    const t = await s.run(['sh', '-c', BYTES])
    const person = await attachViewer(s, t, 80, 24)

    // arrow keys still wait for quiet, without creating a draft
    person.typed('\x1b[A')
    const started = Date.now()
    await s.send(t, 'x')
    expect(Date.now() - started, 'sent too early').toBeGreaterThanOrEqual(500)
  })

  it('a send waits for the person to send or clear their draft', async () => {
    const s = await session({ HC_DRAFT_MS: '2000' })
    const t = await s.run(['sh', '-c', BYTES])
    const person = await attachViewer(s, t, 80, 24)
    for (const clear of ['\r', '\x7f\x7f\x7f']) {
      person.typed('hey')
      let finished = false
      const sender = s.send(t, 'x').finally(() => {
        finished = true
      })
      await sleep(900)
      expect(finished, 'submitted the unfinished draft').toBe(false)
      const cleared = Date.now()
      person.typed(clear)
      await sender
      const elapsed = Date.now() - cleared
      if (clear === '\r') expect(elapsed, 'did not release immediately').toBeLessThan(750)
      else expect(elapsed, 'backspace keeps the quiet wait').toBeGreaterThanOrEqual(500)
    }
    person.typed('walk away')
    const start = Date.now()
    await s.send(t, 'after cap')
    expect(Date.now() - start).toBeGreaterThanOrEqual(1900)
  })

  it('an abandoned draft send never types and does not hold up interrupt', async () => {
    const s = await session({ HC_DRAFT_MS: '2000' })
    const t = await s.agent(`r state=idle; ${BYTES}`)
    await waitUntil('reported', async () => (await s.get(t)).reported === true)
    const person = await attachViewer(s, t, 80, 24)
    person.typed('draft')
    // a caller that goes away while its send waits for the draft: its line closes
    const caller = s.core.connect()
    s.closeLater(() => caller.close())
    let finished = false
    const abandoned = caller.call('terminal.send', { terminal: t, text: '^abandoned', caller: 'floor:abandoned' }).then(
      () => 'sent',
      (error: unknown) => error,
    ).finally(() => {
      finished = true
    })
    await sleep(200)
    expect(finished).toBe(false)
    const start = Date.now()
    await s.api.call('terminal.interrupt', { terminal: t })
    expect(Date.now() - start, 'interrupt queued behind the draft').toBeLessThan(500)
    caller.close()
    expect(await abandoned).toMatchObject({ kind: 'closed', uncertain: true })

    // a send cancelled with $/cancelRequest (the client's AbortSignal) while it waits
    const cancel = new AbortController()
    const held = s.api.call('terminal.send', { terminal: t, text: '^cancelled', caller: 'floor:cancel' }, { signal: cancel.signal }).then(
      () => 'sent',
      (error: unknown) => error,
    )
    await sleep(100)
    cancel.abort()
    expect(await held).toMatchObject({ kind: 'aborted' })
    await sleep(100)
    person.typed('\r')
    await sleep(500)
    expect(await s.text(t), 'abandoned send typed its first byte').not.toContain('5e')
    await s.send(t, 'z')
    await shows(s, t, '7a')
  })

  it('agent clear keys end the tracked draft', async () => {
    const s = await session({ HC_DRAFT_MS: '5000' })
    const t = await s.run(['sh', '-c', BYTES])
    const person = await attachViewer(s, t, 80, 24)
    for (const clear of ['enter', 'ctrl+c', 'ctrl+u']) {
      person.typed('draft')
      await s.api.call('terminal.keys', { terminal: t, keys: [clear] })
      person.typed('\x1b[A')
      const start = Date.now()
      await s.send(t, 'x')
      expect(Date.now() - start, `${clear}: stale draft held send`).toBeLessThan(2000)
    }
  })

  it('a program that never reads its input stalls nobody', async () => {
    const s = await session()
    // raw mode: the terminal driver blocks writers instead of dropping input
    const deaf = await s.run(['sh', '-c', 'stty raw -echo; echo deaf; sleep 100'])
    await shows(s, deaf, 'deaf')
    // far more than a terminal's input buffer holds, on a line of its own
    const sender = s.core.connect()
    s.closeLater(() => sender.close())
    const sending = sender.call('terminal.send', { terminal: deaf, text: 'x'.repeat(256 * 1024), caller: 'floor:flood' }).then(() => 'sent', (error: unknown) => error)
    await sleep(300)
    const started = Date.now()
    const other = await s.run(['sh', '-c', 'echo still-fine; sleep 100'])
    await shows(s, other, 'still-fine')
    expect(Date.now() - started).toBeLessThan(2000)
    await s.api.call('terminal.kill', { terminal: deaf })
    await sending
  })

  it("keys follow the program's keyboard modes", async () => {
    const s = await session()
    // one byte at a time; unquoted $c drops the padding some od builds put before each byte
    const probe = "stty raw -echo; printf '\\033[?1hready\\n'; while c=$(dd bs=1 count=1 2>/dev/null | od -An -tx1) && [ -n \"$c\" ]; do printf ' %s' $c; done"
    const t = await s.run(['sh', '-c', probe])
    await shows(s, t, 'ready')
    await s.api.call('terminal.keys', { terminal: t, keys: ['up', 'ctrl+c', ...Array<string>(12).fill('a')] })
    await shows(s, t, '1b 4f 41 03 61')
    const { code, error } = await s.err(['keys', t, 'hyper+q'])
    expect([code, error.error.kind]).toEqual([6, 'invalid_params'])
    expect((await refused(s.api.call('terminal.keys', { terminal: t, keys: ['hyper+q'] }))).kind).toBe('invalid_params')
  })

  it('interrupt reports what it observed', async () => {
    const s = await session()
    const interrupt = (t: string) => s.api.call('terminal.interrupt', { terminal: t, timeout: 1 })
    const stops = await s.agent('stty raw -echo; r state=working; dd bs=1 count=1 >/dev/null 2>&1; r state=idle; sleep 100')
    const stubborn = await s.agent('stty raw -echo; r state=working; sleep 100')
    const quits = await s.agent('stty raw -echo; r state=working; dd bs=1 count=1 >/dev/null 2>&1; exit 0')
    for (const t of [stops, stubborn, quits]) await waitUntil('working', async () => (await s.state(t)) === 'working')
    const r = await interrupt(stops)
    expect([r.outcome, r.key]).toEqual(['stopped', 'esc'])
    expect((await interrupt(stubborn)).outcome).toBe('still_working')
    expect((await interrupt(quits)).outcome).toBe('exited')

    // no status reports: a shell that gets its prompt back has stopped its job
    const shell = await s.run(['sh', '-i'])
    await s.send(shell, 'sleep 100')
    await sleep(300)
    const shellStop = await interrupt(shell)
    expect([shellStop.outcome, shellStop.key]).toEqual(['stopped', 'ctrl+c'])
    const deaf = await s.run(['sh', '-c', "trap '' INT; echo deaf; while :; do sleep 0.1; done"])
    // the trap is in place
    await shows(s, deaf, 'deaf')
    expect((await interrupt(deaf)).outcome).toBe('unknown')

    const { code, error } = await s.err(['send', quits, 'x'])
    expect([code, error.error.kind]).toEqual([11, 'finished'])
    expect((await refused(s.send(quits, 'x'))).kind).toBe('finished')
  })
})

// Dropped: 'heavy_traffic_both_ways_freezes_nothing': a 2 MB send against a `yes` flood of cursor queries is a load test; the host is shared by every agent tonight.
// Dropped: 'planned_restart_keeps_the_draft_and_its_original_deadline': server.restart hands the programs to a new core process; the floor never restarts the core.
// Dropped: 'invalid_delivery_durations_use_defaults_without_losing_the_terminal': rewrites hc's config.toml; the floor never writes hc's config.
// Dropped: 'draft_wait_config_releases_a_send_and_zero_keeps_only_the_quiet_pause': rewrites hc's config.toml; the floor never writes hc's config.
// Dropped: 'half_closed_callers_keep_their_sends': a half-closed plain socket; the floor's client keeps one framed line open.
// Dropped: 'held_sends_keep_order_and_leave_interrupt_free_during_the_next_draft': two sends held at once into one terminal; the floor sends one at a time per worker.
