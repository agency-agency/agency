// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-model.test.ts
// Changed: vitest; no host option (the floor's model is Linux-local). K2: cases for what the model keeps of each terminal
// (seq, the label filter, a reseed, the held second rest report, the sticky app), which chat-status's StatusModel reads.
import { describe, expect, it } from 'vitest'
import { coreModel, terminalAgent, terminalShown } from '../src/core-model.ts'

/** A model as a consumer makes one: each terminal's first turn is the one it had when first seen. */
function model() {
  const firstTurns = new Map<string, number>()
  return coreModel({
    firstTurn: (terminal) => {
      if (!firstTurns.has(terminal.address)) firstTurns.set(terminal.address, terminal.turn ?? 0)
      return firstTurns.get(terminal.address)!
    },
  })
}

const working = { app: 'claude-code', state: 'working' }
const idle = { app: 'claude-code', state: 'idle' }

describe('coreModel', () => {
  it('events before the snapshot wait', () => {
    const core = model()
    expect(core.event({ type: 'status', terminal: 't1', data: { status: idle } })).toEqual([])
    expect(core.event({ type: 'turn', terminal: 't1', data: { turn: 2 } })).toEqual([])
    expect(core.event({ type: 'created', terminal: 't2', data: { address: 't2', turn: 0 } })).toEqual([])
    // the snapshot answers them in the order they came, as if they came after it
    expect(core.seed([{ address: 't1', status: working, turn: 1, labels: { 'herdr.seen': '1' } }])).toEqual([
      { type: 'status', terminal: 't1', status: idle, shown: 'done', agent: 'claude' },
      { type: 'created', terminal: 't2' },
    ])
  })

  it('a turn decides done, not the status before it', () => {
    const core = model()
    expect(core.seed([{ address: 't1', status: working, turn: 3, labels: { 'herdr.seen': '3' } }])).toEqual([])
    expect(core.event({ type: 'status', terminal: 't1', data: { status: idle } })).toEqual([])
    expect(core.event({ type: 'turn', terminal: 't1', data: { turn: 4 } })).toEqual([
      { type: 'status', terminal: 't1', status: idle, shown: 'done', agent: 'claude' },
    ])
  })

  it('another machine\'s events are dropped', () => {
    const core = model()
    expect(core.seed([{ address: 'vps/t2', status: idle, turn: 0 }, { address: 't1', turn: 0 }])).toEqual([])
    expect(core.event({ type: 'created', terminal: 'vps/t3', data: { address: 'vps/t3', turn: 0 } })).toEqual([])
    expect(core.event({ type: 'status', terminal: 'vps/t2', data: { status: working } })).toEqual([])
    expect(core.event({ type: 'finished', terminal: 'vps/t2', data: { reason: 'exited', exit_code: 0 } })).toEqual([])
    expect(core.event({ type: 'doc', machine: 'vps', data: { name: 'herdr-app', version: 1 } })).toEqual([])
    expect(core.event({ type: 'created', terminal: 't4', data: { address: 't4', turn: 0 } })).toEqual([{ type: 'created', terminal: 't4' }])
  })

  it('a kill is a close without an exit', () => {
    const core = model()
    expect(core.seed([{ address: 't1', turn: 0 }, { address: 't2', turn: 0 }])).toEqual([])
    expect(core.event({ type: 'finished', terminal: 't1', data: { reason: 'killed', signal: 1 } })).toEqual([{ type: 'closed', terminal: 't1' }])
    expect(core.event({ type: 'finished', terminal: 't2', data: { reason: 'exited', exit_code: 3 } })).toEqual([{ type: 'exited', terminal: 't2' }, { type: 'closed', terminal: 't2' }])
  })
})

describe('coreModel: the terminals it keeps (K2)', () => {
  const shown = (core: ReturnType<typeof coreModel>, address: string) => {
    const terminal = core.terminal(address)
    return terminal && terminalShown(terminal)
  }

  it('keeps each terminal\'s facts; a title and a lost program change them, a finished one is no longer live', () => {
    const core = coreModel()
    core.seed([{ address: 't1', name: 'w1', cwd: '/w', argv: ['claude'], pid: 7, turn: 2, labels: { a: 'b', n: 1 }, status: { ...idle, progress: 5, title: 'x' }, reported: true, foreground: { pid: 9, name: 'claude' } }], 3)
    expect(core.terminal('t1')).toMatchObject({ address: 't1', name: 'w1', cwd: '/w', argv: ['claude'], pid: 7, turn: 2, firstTurn: 2, labels: { a: 'b' }, status: { ...idle, progress: 5, title: 'x' }, app: 'claude-code', reported: true, foreground: { pid: 9, name: 'claude', argv: ['claude'], cwd: '' }, live: true, held: false })
    expect(core.seq).toBe(3)
    expect(core.event({ type: 'title', terminal: 't1', data: { title: 'hi' } })).toEqual([])
    expect(core.terminal('t1')?.title).toBe('hi')
    expect(core.event({ type: 'lost', terminal: 't1', data: { reason: 'holder_lost' } })).toEqual([{ type: 'updated', terminal: 't1' }])
    expect(core.terminal('t1')).toMatchObject({ pid: null, foreground: null, reason: 'holder_lost', live: true })
    const before = core.terminal('t1')
    core.event({ type: 'finished', terminal: 't1', data: { reason: 'exited', exit_code: 2 } })
    expect(core.terminal('t1')).toMatchObject({ live: false, reason: 'exited', exitCode: 2 })
    // a new object on every change: what a caller held stays as it was
    expect(before?.live).toBe(true)
  })

  it('an event at or below the last seq is stale; a seed takes its seq as it is', () => {
    const core = coreModel()
    core.seed([{ address: 't1', turn: 0 }], 10)
    expect(core.event({ type: 'status', terminal: 't1', data: { status: working } }, 10)).toEqual([])
    expect(core.event({ type: 'status', terminal: 't1', data: { status: working } }, 11)).toEqual([{ type: 'status', terminal: 't1', status: working, shown: 'working', agent: 'claude' }])
    expect(core.seq).toBe(11)
    core.seed([{ address: 't1', turn: 0 }], 0)
    expect(core.seq).toBe(0)
    expect(core.event({ type: 'turn', terminal: 't1', data: { turn: 1 } }, 1)).toEqual([])
    expect(core.terminal('t1')?.turn).toBe(1)
  })

  it('a seed replaces everything: a terminal it no longer lists is closed', () => {
    const core = coreModel()
    core.seed([{ address: 't1', turn: 0 }, { address: 't2', turn: 0 }])
    expect(core.seed([{ address: 't2', turn: 0 }, { address: 't3', turn: 0 }])).toEqual([{ type: 'closed', terminal: 't1' }])
    expect(core.terminals().map((terminal) => terminal.address)).toEqual(['t2', 't3'])
  })

  it('a label filter: a terminal that stops matching is closed, one that starts matching arrives with its record', () => {
    const core = coreModel({ labels: { 'floor.id': '1' } })
    core.seed([{ address: 't1', turn: 0, labels: { 'floor.id': '1' } }, { address: 't9', turn: 0, labels: {} }])
    expect(core.terminals().map((terminal) => terminal.address)).toEqual(['t1'])
    expect(core.event({ type: 'labels', terminal: 't1', data: { labels: { 'floor.id': '2' } } })).toEqual([{ type: 'closed', terminal: 't1' }])
    expect(core.event({ type: 'labels', terminal: 't5', data: { labels: { 'floor.id': '1' }, record: { address: 't5', turn: 0, labels: { 'floor.id': '1' } } } })).toEqual([{ type: 'created', terminal: 't5' }])
    expect(core.terminals().map((terminal) => terminal.address)).toEqual(['t5'])
  })

  it('a second rest report before the turn event waits for it too', () => {
    const core = coreModel()
    core.seed([{ address: 't1', status: working, turn: 3, labels: { 'herdr.seen': '3' } }])
    expect(core.event({ type: 'status', terminal: 't1', data: { status: idle } })).toEqual([])
    expect(core.event({ type: 'status', terminal: 't1', data: { status: { ...idle, state: 'done' } } })).toEqual([])
    expect(shown(core, 't1')).toBe('working')
    expect(core.event({ type: 'turn', terminal: 't1', data: { turn: 4 } })).toEqual([{ type: 'status', terminal: 't1', status: { ...idle, state: 'done' }, shown: 'done', agent: 'claude' }])
  })

  it('the last 7501 app names the agent until hc clears the status; a restarted program replaces the record', () => {
    const core = coreModel()
    core.seed([{ address: 't1', argv: ['sh'], status: idle, turn: 0 }])
    core.event({ type: 'status', terminal: 't1', data: { status: { state: 'working' } } })
    expect(terminalAgent(core.terminal('t1')!)).toBe('claude')
    core.event({ type: 'status', terminal: 't1', data: { status: null } })
    expect(terminalAgent(core.terminal('t1')!)).toBeNull()
    expect(core.event({ type: 'restarted', terminal: 't1', data: { address: 't1', argv: ['codex'], status: { state: 'working', app: 'codex' }, turn: 0 } })).toEqual([
      { type: 'updated', terminal: 't1' },
      { type: 'status', terminal: 't1', status: { state: 'working', app: 'codex' }, shown: 'working', agent: 'codex' },
    ])
  })

  it('a turn that ended on a prompt is not a finished one: idle after a deny, done after the next turn (C12)', () => {
    const core = coreModel()
    const blocked = { app: 'claude-code', state: 'blocked', kind: 'permission', msg: 'approve Bash: touch x' }
    core.seed([{ address: 't1', status: idle, turn: 4, labels: { 'herdr.seen': '4' } }])
    core.event({ type: 'status', terminal: 't1', data: { status: working } })
    core.event({ type: 'status', terminal: 't1', data: { status: blocked } })
    // hc counts the prompt as a turn
    expect(core.event({ type: 'turn', terminal: 't1', data: { turn: 5, state: 'blocked' } })).toEqual([])
    expect(core.terminal('t1')).toMatchObject({ turn: 5, restTurn: 4 })
    // deny: Claude interrupts the turn and says idle, with no turn of its own (the prompt's kind and message go: updated)
    expect(core.event({ type: 'status', terminal: 't1', data: { status: idle } })).toEqual([{ type: 'updated', terminal: 't1' }, { type: 'status', terminal: 't1', status: idle, shown: 'idle', agent: 'claude' }])
    // the next prompt runs and ends: that turn is done
    core.event({ type: 'status', terminal: 't1', data: { status: working } })
    core.event({ type: 'status', terminal: 't1', data: { status: { ...idle, state: 'done' } } })
    expect(core.event({ type: 'turn', terminal: 't1', data: { turn: 6, state: 'done' } })).toEqual([{ type: 'status', terminal: 't1', status: { ...idle, state: 'done' }, shown: 'done', agent: 'claude' }])
  })

  it('an explicit done straight after a prompt ends the prompt\'s turn: an allow the program never reported working after (review K2 finding 1)', () => {
    const core = coreModel()
    const blocked = { app: 'claude-code', state: 'blocked', kind: 'permission', msg: 'approve Bash: touch x' }
    core.seed([{ address: 't1', status: idle, turn: 4, labels: { 'herdr.seen': '4' } }])
    core.event({ type: 'status', terminal: 't1', data: { status: working } })
    core.event({ type: 'status', terminal: 't1', data: { status: blocked } })
    core.event({ type: 'turn', terminal: 't1', data: { turn: 5, state: 'blocked' } })
    // allowed, and the program's next word is done, with no working between (hc counts no turn for it)
    expect(core.event({ type: 'status', terminal: 't1', data: { status: { ...idle, state: 'done' } } })).toEqual([{ type: 'updated', terminal: 't1' }, { type: 'status', terminal: 't1', status: { ...idle, state: 'done' }, shown: 'done', agent: 'claude' }])
    expect(core.terminal('t1')).toMatchObject({ turn: 5, restTurn: 5 })
    // a question answered and reported idle keeps the C12 rule: idle
    core.seed([{ address: 't2', status: idle, turn: 2, labels: { 'herdr.seen': '2' } }])
    core.event({ type: 'status', terminal: 't2', data: { status: working } })
    core.event({ type: 'status', terminal: 't2', data: { status: { app: 'claude-code', state: 'blocked', kind: 'question' } } })
    core.event({ type: 'turn', terminal: 't2', data: { turn: 3, state: 'blocked' } })
    core.event({ type: 'status', terminal: 't2', data: { status: idle } })
    expect(shown(core, 't2')).toBe('idle')
  })

  it('a finished turn nobody read stays done across a prompt; agy\'s plan review ends a turn at rest', () => {
    const core = coreModel()
    core.seed([{ address: 't1', status: working, turn: 3, labels: { 'herdr.seen': '3' } }])
    core.event({ type: 'status', terminal: 't1', data: { status: { ...idle, state: 'done' } } })
    core.event({ type: 'turn', terminal: 't1', data: { turn: 4, state: 'done' } })
    core.event({ type: 'status', terminal: 't1', data: { status: working } })
    core.event({ type: 'status', terminal: 't1', data: { status: { app: 'claude-code', state: 'blocked', kind: 'permission' } } })
    core.event({ type: 'turn', terminal: 't1', data: { turn: 5, state: 'blocked' } })
    expect(core.event({ type: 'status', terminal: 't1', data: { status: idle } })).toEqual([{ type: 'updated', terminal: 't1' }, { type: 'status', terminal: 't1', status: idle, shown: 'done', agent: 'claude' }])
    const review = { app: 'antigravity', state: 'blocked', kind: 'permission', msg: 'Approve plan' }
    core.seed([{ address: 't2', status: { app: 'antigravity', state: 'working' }, turn: 0 }])
    expect(core.event({ type: 'status', terminal: 't2', data: { status: review } })).toEqual([])
    expect(core.event({ type: 'turn', terminal: 't2', data: { turn: 1, state: 'blocked' } })).toEqual([{ type: 'status', terminal: 't2', status: review, shown: 'done', agent: 'agy' }])
  })

  it('a reseed at the same turn keeps the last rest turn; a turn that moved takes the record\'s', () => {
    const core = coreModel()
    core.seed([{ address: 't1', status: working, turn: 4, labels: { 'herdr.seen': '4' } }])
    core.event({ type: 'status', terminal: 't1', data: { status: { app: 'claude-code', state: 'blocked', kind: 'permission' } } })
    core.event({ type: 'turn', terminal: 't1', data: { turn: 5, state: 'blocked' } })
    core.seed([{ address: 't1', status: idle, turn: 5, labels: { 'herdr.seen': '4' } }])
    expect(shown(core, 't1')).toBe('idle')
    core.seed([{ address: 't1', status: idle, turn: 6, labels: { 'herdr.seen': '4' } }])
    expect(shown(core, 't1')).toBe('done')
  })
})
