// Derived from devswha/ovis@741a7f1d (MIT), server/claude-settings-file.test.ts
// The settingsFile cases, ported to vitest: bun's spyOn(fs, ...) becomes a partial vi.mock of node:fs whose renameSync
// and rmSync call through unless a case says otherwise. settingsFileArgs, claudeSettingsDir and agentStartArgs were
// dropped by C5 (NOT-PORTED.md).
import * as fs from 'node:fs'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { settingsFile } from '../../src/settings-file.ts'
import { tempRoot } from '../helpers.ts'

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  return { ...real, renameSync: vi.fn(real.renameSync), rmSync: vi.fn(real.rmSync) }
})
const real = await vi.importActual<typeof import('node:fs')>('node:fs')
const renameSync = vi.mocked(fs.renameSync)
const rmSync = vi.mocked(fs.rmSync)
afterEach(() => {
  renameSync.mockReset().mockImplementation(real.renameSync)
  rmSync.mockReset().mockImplementation(real.rmSync)
})

const ULTRACODE = JSON.stringify({ ultracode: true })

describe('settingsFile', () => {
  /** renameSync refused as Windows refuses it for a moment, after `meanwhile` ran with its target */
  const refuseRenames = (meanwhile: (target: string) => void = () => {}) => {
    renameSync.mockReset().mockImplementation((_from, target) => {
      meanwhile(String(target))
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    })
    return renameSync
  }
  const anotherLaunch = (target: string) => writeFileSync(target, ULTRACODE)

  it('names a file by its text and writes the same text once', () => {
    const dir = join(tempRoot(), 'claude-settings')
    const path = settingsFile(ULTRACODE, dir)
    expect(dirname(path)).toBe(dir)
    expect(readFileSync(path, 'utf8')).toBe(ULTRACODE)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const first = statSync(path)
    expect(settingsFile(ULTRACODE, dir)).toBe(path)
    expect(statSync(path).ino).toBe(first.ino)
    const other = settingsFile(JSON.stringify({ ultracode: false }), dir)
    expect(other).not.toBe(path)
    expect(readFileSync(other, 'utf8')).toBe('{"ultracode":false}')
    expect(readdirSync(dir).sort()).toEqual([path, other].map((file) => file.slice(dir.length + 1)).sort())
  })

  it('makes the file and finds it again with no rename, which Windows can refuse for a moment', () => {
    const dir = tempRoot()
    const renames = refuseRenames()
    const path = settingsFile(ULTRACODE, dir)
    expect(readFileSync(path, 'utf8')).toBe(ULTRACODE)
    expect(settingsFile(ULTRACODE, dir)).toBe(path)
    expect(renames).not.toHaveBeenCalled()
    writeFileSync(path, '{"ultracode":')
    expect(() => settingsFile(ULTRACODE, dir)).toThrow('EPERM')
    expect(renames).toHaveBeenCalledTimes(1)
    expect(readdirSync(dir)).toEqual([basename(path)])
  })

  it('takes the file another launch put in place when Windows refuses the rename over it', () => {
    const dir = tempRoot()
    const path = settingsFile(ULTRACODE, dir)
    writeFileSync(path, '{"ultracode":')
    const renames = refuseRenames(anotherLaunch)
    expect(settingsFile(ULTRACODE, dir)).toBe(path)
    expect(renames).toHaveBeenCalledTimes(1)
    expect(readFileSync(path, 'utf8')).toBe(ULTRACODE)
    expect(readdirSync(dir)).toEqual([basename(path)])
  })

  it("still checks the file, and tells the rename's error, when the temporary file cannot be removed either", () => {
    const dir = tempRoot()
    const path = settingsFile(ULTRACODE, dir)
    let concurrent = true
    refuseRenames((target) => { if (concurrent) anotherLaunch(target) })
    rmSync.mockReset().mockImplementation(() => {
      throw Object.assign(new Error('EBUSY: resource busy or locked, rm'), { code: 'EBUSY' })
    })
    writeFileSync(path, '{"ultracode":')
    expect(settingsFile(ULTRACODE, dir)).toBe(path)
    expect(readFileSync(path, 'utf8')).toBe(ULTRACODE)
    concurrent = false
    writeFileSync(path, '{"ultracode":')
    expect(() => settingsFile(ULTRACODE, dir)).toThrow('EPERM')
    expect(rmSync).toHaveBeenCalledTimes(2)
    // the temporary files rmSync could not remove are left; clean them with the real one
    rmSync.mockReset().mockImplementation(real.rmSync)
  })

  it('writes again over a file under its name that holds other text', () => {
    const dir = tempRoot()
    const path = settingsFile(ULTRACODE, dir)
    writeFileSync(path, '{"ultracode":')
    expect(settingsFile(ULTRACODE, dir)).toBe(path)
    expect(readFileSync(path, 'utf8')).toBe(ULTRACODE)
  })
})
