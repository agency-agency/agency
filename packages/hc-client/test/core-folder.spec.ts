// A test core's folder is its own: two runs whose processes share a pid (each runtime-test has a PID namespace of its
// own, so concurrent runs see the same small pids) and a base (/var/tmp is not private) never get, or delete, one folder.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { coreFolder } from '../src/testing.ts'

let base = ''
afterEach(() => { if (base) rmSync(base, { recursive: true, force: true }); base = '' })

describe('coreFolder', () => {
  it('makes a new folder each call and leaves a folder another run made under the same base alone', () => {
    base = mkdtempSync(join(tmpdir(), 'hcf-'))
    // What another run with this process's pid made: the names a pid-and-counter scheme would choose next.
    const theirs = [1, 2, 3].map(n => join(base, `ff-hc-${process.pid}-${n}`))
    for (const folder of theirs) { mkdirSync(join(folder, 'run'), { recursive: true }); writeFileSync(join(folder, 'run', 'hc.sock'), '') }
    const first = coreFolder(base)
    const second = coreFolder(base)
    for (const folder of theirs) expect(existsSync(join(folder, 'run', 'hc.sock'))).toBe(true)
    expect(theirs).not.toContain(first.root)
    expect(second.root).not.toBe(first.root)
    expect(basename(first.root)).toMatch(/^ff-hc-/)
    expect(readdirSync(first.root).sort()).toEqual(['config', 'home', 'run', 'state'])
    expect(first.env['HC_SOCKET']).toBe(join(first.root, 'run', 'hc.sock'))
  })
})
