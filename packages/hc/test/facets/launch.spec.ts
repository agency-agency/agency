import { HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { createHcLaunch } from '../../src/facets/launch.ts'
import { HcNameTaken, HcPortError } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

const RAW = {
  address: 't1',
  argv: ['sh'],
  cwd: '/tmp',
  state: 'live',
  labels: {},
  cols: 200,
  rows: 120,
  created_ms: 1,
  screen: 'exact',
}

describe('createHcLaunch', () => {
  it('supports argv launch, line launch, and bare shell launch', async () => {
    const { connection, script } = scripted(() => RAW)
    const launch = createHcLaunch(connection)

    const argvInput = ['claude', 'fix bug']
    const r1 = await launch({ argv: argvInput })
    expect(r1.terminal).toMatchObject({ address: 't1', state: 'live', turn: 0, reported: false, exit_code: null, signal: null })
    expect(r1.output).toBeUndefined()
    expect(r1.wait).toBeUndefined()

    const r2 = await launch({ line: 'echo hi && pwd' })
    expect(r2.terminal.address).toBe('t1')

    const r3 = await launch({})
    expect(r3.terminal.address).toBe('t1')

    expect(script.calls).toEqual([
      { method: 'terminal.run', params: { argv: ['claude', 'fix bug'] } },
      { method: 'terminal.run', params: { line: 'echo hi && pwd' } },
      { method: 'terminal.run', params: {} },
    ])
    expect(script.calls[0]!.params!.argv).not.toBe(argvInput)
  })

  it('forwards optional fields and options.caller and maps output and wait results', async () => {
    const { connection, script } = scripted(() => ({
      ...RAW,
      address: 'nas/t7',
      name: 'worker-1.a_b',
      parent: 't0',
      keep: true,
      rm: false,
      output: 'done\n',
      wait: { terminal: 'nas/t7', ended: true, reason: 'exit', exit_code: 0, turn: 2 },
    }))
    const launch = createHcLaunch(connection, { caller: 'agency:master-1' })

    const res = await launch({
      argv: ['node', 'app.js'],
      cwd: '/work',
      env: { NODE_ENV: 'test' },
      labels: { role: 'worker' },
      name: 'worker-1.a_b',
      parent: 't0',
      size: { cols: 120, rows: 40 },
      display: { fg: '#ffffff', bg: '#000000', cursor: '#00ff00', cell: [8, 16] },
      keep: true,
      rm: false,
      outlive_parent: true,
      no_parent: false,
      no_notify: true,
      wait: true,
      timeout: 30,
      on: 'nas',
    })

    expect(script.calls).toEqual([
      {
        method: 'terminal.run',
        params: {
          caller: 'agency:master-1',
          argv: ['node', 'app.js'],
          cwd: '/work',
          env: { NODE_ENV: 'test' },
          labels: { role: 'worker' },
          name: 'worker-1.a_b',
          parent: 't0',
          size: { cols: 120, rows: 40 },
          display: { fg: '#ffffff', bg: '#000000', cursor: '#00ff00', cell: [8, 16] },
          keep: true,
          rm: false,
          outlive_parent: true,
          no_parent: false,
          no_notify: true,
          wait: true,
          timeout: 30,
          on: 'nas',
        },
      },
    ])

    expect(res).toEqual({
      terminal: {
        address: 'nas/t7',
        name: 'worker-1.a_b',
        argv: ['sh'],
        cwd: '/tmp',
        state: 'live',
        exit_code: null,
        signal: null,
        created_ms: 1,
        cols: 200,
        rows: 120,
        labels: {},
        parent: 't0',
        keep: true,
        rm: false,
        status: null,
        status_ms: null,
        turn: 0,
        reported: false,
        screen: 'exact',
        output: 'done\n',
        wait: { terminal: 'nas/t7', ended: true, reason: 'exit', exit_code: 0, turn: 2 },
      },
      output: 'done\n',
      wait: {
        terminal: 'nas/t7',
        ended: true,
        reason: 'exit',
        status: null,
        exit_code: 0,
        signal: null,
        turn: 2,
        children: [],
        from: null,
      },
    })
  })

  it('keeps the children and the from of a wait, as the waits facet does', async () => {
    const child = { terminal: 'nas/t8', ended: true, reason: 'exit', exit_code: 1, turn: 1 }
    const { connection } = scripted(() => ({ ...RAW, wait: { terminal: 'nas/t7', ended: true, reason: 'children', turn: 2, children: [child], from: 'nas/t8' } }))
    const res = await createHcLaunch(connection)({ argv: ['sh'], wait: true })
    expect(res.wait).toMatchObject({ ended: true, reason: 'children', from: 'nas/t8', children: [{ terminal: 'nas/t8', exit_code: 1, children: [], from: null }] })
  })

  it('refuses invalid params locally without calling connection.call', async () => {
    const { connection, script } = scripted(() => RAW)
    const launch = createHcLaunch(connection)

    const cases = [
      { argv: ['sh'], line: 'echo hi' },
      { argv: [] },
      { name: '' },
      { name: 'a'.repeat(33) },
      { name: 'BadName' },
      { name: 'bad name' },
    ]

    for (const req of cases) {
      const err = await launch(req).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(HcPortError)
      expect(err).toMatchObject({ kind: 'invalid_params', method: 'terminal.run' })
    }
    expect(script.calls).toEqual([])
  })

  it('maps name_taken, spawn_failed, and invalid_template errors', async () => {
    const { connection } = scripted((_method, params) => {
      const name = params?.['name']
      if (name === 'taken') return new HcReplyError('name_taken', 'name already in use')
      if (name === 'spawn') return new HcReplyError('spawn_failed', 'enoent')
      return new HcReplyError('invalid_template', 'unknown template')
    })
    const launch = createHcLaunch(connection)

    const e1 = await launch({ name: 'taken', argv: ['sh'] }).catch((e: unknown) => e)
    expect(e1).toBeInstanceOf(HcNameTaken)
    expect(e1).toMatchObject({ kind: 'name_taken', method: 'terminal.run' })

    const e2 = await launch({ name: 'spawn', argv: ['missing'] }).catch((e: unknown) => e)
    expect(e2).toBeInstanceOf(HcPortError)
    expect(e2).toMatchObject({ kind: 'spawn_failed', method: 'terminal.run' })

    const e3 = await launch({ name: 'tpl', argv: ['badtpl'] }).catch((e: unknown) => e)
    expect(e3).toBeInstanceOf(HcPortError)
    expect(e3).toMatchObject({ kind: 'invalid_template', method: 'terminal.run' })
  })
})
