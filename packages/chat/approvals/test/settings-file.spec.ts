// settingsFile: content-addressed, private, written once, and never through a link.
import { lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { settingsFile } from '../src/settings-file.ts'
import { tempRoot } from './helpers.ts'

describe('settingsFile', () => {
  it('names a file by the sha256 of what it holds, mode 0600, and writes the same text once', () => {
    const dir = join(tempRoot(), 'h')
    const json = JSON.stringify({ hooks: {} })
    const path = settingsFile(json, dir)
    expect(path).toMatch(new RegExp(`^${dir}/[0-9a-f]{64}\\.json$`))
    expect(readFileSync(path, 'utf8')).toBe(json)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    const inode = statSync(path).ino
    expect(settingsFile(json, dir)).toBe(path)
    expect(statSync(path).ino).toBe(inode)
    expect(settingsFile('key-text', dir, '.key')).toMatch(/\.key$/)
    expect(readdirSync(dir)).toHaveLength(2)
  })

  it('replaces a file under its name that holds other text, and leaves no temporary file', () => {
    const dir = join(tempRoot(), 'h')
    const json = JSON.stringify({ a: 1 })
    const path = settingsFile(json, dir)
    writeFileSync(path, '{"a":')
    expect(settingsFile(json, dir)).toBe(path)
    expect(readFileSync(path, 'utf8')).toBe(json)
    expect(readdirSync(dir)).toEqual([path.slice(dir.length + 1)])
  })

  it('refuses an entry that is a link, and a folder on the way that is one', () => {
    const root = tempRoot()
    const dir = join(root, 'h')
    const json = JSON.stringify({ b: 2 })
    const path = settingsFile(json, dir)
    const target = join(root, 'elsewhere.json')
    writeFileSync(target, json)
    const name = path.slice(dir.length + 1)
    const linked = join(root, 'h2')
    mkdirSync(linked, { mode: 0o700 })
    symlinkSync(target, join(linked, name))
    expect(() => settingsFile(json, linked)).toThrow(/redirected/)
    expect(lstatSync(join(linked, name)).isSymbolicLink()).toBe(true)
    const real = join(root, 'real')
    mkdirSync(real)
    symlinkSync(real, join(root, 'via'))
    expect(() => settingsFile(json, join(root, 'via', 'h'))).toThrow(/redirected approvals folder/)
    expect(readdirSync(real)).toEqual([])
  })
})
