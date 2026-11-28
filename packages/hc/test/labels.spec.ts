import { describe, expect, it } from 'vitest'

import { LABEL, caller, callerMasterId, floorFilter, floorLabels, isFloorTerminal, readFloorLabels } from '../src/index.ts'

describe('floor labels', () => {
  it('uses the plan §2.6 keys', () => {
    expect(Object.values(LABEL)).toEqual([
      'floor.id',
      'floor.ticket',
      'floor.assignment',
      'floor.recipe',
      'floor.worker',
      'floor.role',
      'floor.agency',
      'floor.run',
      'floor.node',
    ])
  })

  it('caller is floor:<master id> and parses back', () => {
    expect(caller('m-42')).toBe('floor:m-42')
    expect(callerMasterId('floor:m-42')).toBe('m-42')
    expect(callerMasterId('herdr:app')).toBeUndefined()
    expect(callerMasterId('floor:')).toBeUndefined()
    expect(() => caller('')).toThrow(TypeError)
  })

  it('floorLabels sets only the present fields and round-trips through readFloorLabels', () => {
    const labels = floorLabels({ masterId: 'm1', ticket: 'tk', assignment: 'as', recipe: 'claude', role: 'worker', run: 'r1', node: 'a1' })
    expect(labels).toEqual({
      'floor.id': 'm1',
      'floor.ticket': 'tk',
      'floor.assignment': 'as',
      'floor.recipe': 'claude',
      'floor.role': 'worker',
      'floor.run': 'r1',
      'floor.node': 'a1',
    })
    expect(readFloorLabels({ ...labels, unrelated: 'x' })).toEqual({
      masterId: 'm1',
      ticket: 'tk',
      assignment: 'as',
      recipe: 'claude',
      role: 'worker',
      run: 'r1',
      node: 'a1',
    })
    expect(floorLabels({ masterId: 'm1', worker: 'helper', role: 'worker' })).toEqual({
      'floor.id': 'm1',
      'floor.worker': 'helper',
      'floor.role': 'worker',
    })
  })

  it('refuses empty values and unknown roles', () => {
    expect(() => floorLabels({ masterId: 'm1', ticket: '' })).toThrow(/ticket/)
    expect(() => floorLabels({ masterId: 'm1', role: 'boss' as 'worker' })).toThrow(/role/)
    expect(() => floorLabels({ masterId: '' })).toThrow(/masterId/)
  })

  it('a terminal without floor.id is not the floor’s; another floor’s id is not ours', () => {
    expect(readFloorLabels({ owner: 'tom' })).toBeUndefined()
    expect(readFloorLabels({ 'floor.id': 'm1', 'floor.role': 'boss' })).toEqual({ masterId: 'm1' })
    expect(isFloorTerminal({ labels: floorFilter('m1') }, 'm1')).toBe(true)
    expect(isFloorTerminal({ labels: floorFilter('m2') }, 'm1')).toBe(false)
    expect(isFloorTerminal({ labels: {} }, 'm1')).toBe(false)
  })
})
