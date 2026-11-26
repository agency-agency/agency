import { describe, expect, it } from 'vitest'
import { AGENCY_USES, FLOOR_USES, check } from '../src/compat.ts'
import { HC_METHODS } from '../src/hc-api.generated.ts'
import { launchEnv } from '../src/index.ts'

describe('AGENCY_USES', () => {
  it('names only methods the hc schema knows (so does FLOOR_USES)', () => {
    for (const method of [...FLOOR_USES, ...AGENCY_USES]) {
      expect(HC_METHODS.includes(method), method).toBe(true)
    }
  })

  it('passes a hello that lists every agency method', () => {
    expect(check({ generation: 1, version: '0.1.22', methods: [...AGENCY_USES], features: [] }, AGENCY_USES)).toBe(null)
  })

  it.each(AGENCY_USES)('reports exactly the missing method when %s is absent', (method) => {
    const methods = AGENCY_USES.filter((m) => m !== method)
    expect(check({ generation: 1, version: '0.1.22', methods, features: [] }, AGENCY_USES)).toEqual({
      kind: 'missing',
      methods: [method],
      features: [],
    })
  })
})

describe('index exports', () => {
  it('exports launchEnv from ../src/index.ts and it drops HC_TERMINAL_ID', () => {
    expect(typeof launchEnv).toBe('function')
    const env = launchEnv({ PATH: '/usr/bin', HOME: '/home/me', HC_TERMINAL_ID: 't-1' })
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/me' })
  })
})
