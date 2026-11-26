import { describe, expect, it } from 'vitest'

import { FakeHc, FakeTerminal } from '../src/fake.ts'
import { runProgram } from '../src/program.ts'
import type { ProgramSpec } from '../src/program.ts'

function spec(overrides: Partial<ProgramSpec> = {}): ProgramSpec {
  return {
    argv: ['agent', '--task'],
    cwd: '/work',
    name: 'test-prog',
    labels: { 'floor.id': 'm1' },
    checkInS: 0.02,
    tailLines: 10,
    ...overrides,
  }
}

describe('runProgram', () => {
  it('returns completed with exitCode 0 on a clean exit', async () => {
    const hc = new FakeHc()
    hc.program('agent', {
      start(terminal: FakeTerminal) {
        terminal.print('hello world')
        terminal.exit(0)
      },
    })

    const result = await runProgram(hc, spec())

    expect(result).toMatchObject({
      status: 'completed',
      exitCode: 0,
      tail: 'hello world',
    })
    expect(result.terminal).toBe('t1')
  })

  it('returns failed with exitCode on a nonzero exit', async () => {
    const hc = new FakeHc()
    hc.program('agent', {
      start(terminal: FakeTerminal) {
        terminal.print('error output')
        terminal.exit(1)
      },
    })

    const result = await runProgram(hc, spec())

    expect(result).toMatchObject({
      status: 'failed',
      exitCode: 1,
      tail: 'error output',
    })
    expect(result.terminal).toBe('t1')
  })

  it('returns failed with detail "refused" when a refusal regex matches tail, even on exit 0', async () => {
    const hc = new FakeHc()
    hc.program('agent', {
      start(terminal: FakeTerminal) {
        terminal.print('I cannot help with that request')
        terminal.exit(0)
      },
    })

    const result = await runProgram(hc, spec({ refusal: [/cannot help/] }))

    expect(result).toMatchObject({
      status: 'failed',
      exitCode: 0,
      detail: 'refused',
      tail: 'I cannot help with that request',
    })
    expect(result.terminal).toBe('t1')
  })

  it('kills the program and returns killed on deadline, removes terminal when remove is set', async () => {
    const hc = new FakeHc()
    // Program that never exits on its own
    hc.program('agent', {
      start(terminal: FakeTerminal) {
        terminal.print('still running')
      },
    })

    const result = await runProgram(
      hc,
      spec({ deadlineS: 0.05, checkInS: 0.02, remove: true }),
    )

    expect(result).toMatchObject({
      status: 'killed',
      detail: 'deadline',
      tail: 'still running',
    })
    expect(result.terminal).toBe('t1')

    // kill was called
    expect(hc.calls.some((c) => c.method === 'kill' && c.args[0] === 't1')).toBe(true)
    // rm was called (remove: true)
    expect(hc.calls.some((c) => c.method === 'rm' && c.args[0] === 't1')).toBe(true)
  })
})
