// The page run's own pieces (plan P3 C11), with no hc core and no browser: the SSE parser it reads the stream with,
// the Chromium finder, and its sandbox gate (run-page refuses, exit 2, before any socket or port).
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { findChromium } from '../page/cdp.ts'
import { SseParser } from '../page/http.ts'

const LAUNCHER = join(import.meta.dirname, '..', 'page', 'run-page.mjs')

describe('SseParser', () => {
  it('splits messages on blank lines and keeps event, id and data', () => {
    const p = new SseParser(undefined, () => 7)
    p.feed('retry: 3000\nevent: ready\ndata: {"worker":"w"}\n\nid: 4\ndata: {"type":"conversation","rev":4}\n\n')
    expect(p.messages).toEqual([
      { at: 7, event: 'ready', id: null, data: '{"worker":"w"}' },
      { at: 7, event: 'message', id: '4', data: '{"type":"conversation","rev":4}' },
    ])
  })

  it('joins multi-line data, counts comments, takes CRLF and chunks split anywhere', () => {
    const seen: string[] = []
    const p = new SseParser((m) => seen.push(m.data))
    const text = ': hb\r\ndata: a\r\ndata: b\r\n\r\n: hb\n\ndata:c\n\n'
    for (const ch of text) p.feed(ch)
    expect(seen).toEqual(['a\nb', 'c'])
    expect(p.comments).toBe(2)
  })
})

describe('findChromium', () => {
  const store = mkdtempSync(join(tmpdir(), 'c11-store-'))
  afterAll(() => rmSync(store, { recursive: true, force: true }))
  const add = (name: string, withBin = true): string => {
    const bin = join(store, name, 'bin')
    mkdirSync(bin, { recursive: true })
    if (withBin) writeFileSync(join(bin, 'chromium'), '')
    return join(bin, 'chromium')
  }

  it('picks the newest chromium 100+ that has bin/chromium, and ignores the rest', () => {
    add(`${'a'.repeat(32)}-chromium-151.0.7922.71`)
    const newest = add(`${'b'.repeat(32)}-chromium-151.0.7922.100`)
    add(`${'c'.repeat(32)}-chromium-160.0.1.1`, false)
    add(`${'d'.repeat(32)}-chromium-99.0.1.1`)
    add(`${'e'.repeat(32)}-chromium-unwrapped-170.0.1.1`)
    expect(findChromium({}, store)).toBe(newest)
  })

  it('FF_E2E_CHROMIUM wins when it names a file; a missing store gives undefined', () => {
    const forced = add(`${'f'.repeat(32)}-chromium-120.0.0.1`)
    expect(findChromium({ FF_E2E_CHROMIUM: forced }, store)).toBe(forced)
    expect(findChromium({ FF_E2E_CHROMIUM: join(store, 'nope') }, store)).toBeUndefined()
    expect(findChromium({}, join(store, 'no-such-store'))).toBeUndefined()
  })
})

describe('the page run\'s sandbox gate', () => {
  it('exits 2 outside the sandbox, before any socket or port', () => {
    const run = spawnSync(process.execPath, [LAUNCHER], { env: { ...process.env, HC_SANDBOX_ROOT: '', HC_SOCKET: '' }, encoding: 'utf8', timeout: 30_000 })
    expect(run.status).toBe(2)
    expect(run.stderr).toMatch(/run-page: refusing: HC_SANDBOX_ROOT is unset/)
    const live = spawnSync(process.execPath, [LAUNCHER], {
      env: { ...process.env, HC_SANDBOX_ROOT: '/tmp/none', HC_SOCKET: '/run/user/1000/herdr-core/default.sock' }, encoding: 'utf8', timeout: 30_000,
    })
    expect(live.status).toBe(2)
    expect(live.stderr).toMatch(/live session's socket/)
  })
})
