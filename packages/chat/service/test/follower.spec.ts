// TranscriptFollower: first load from a line boundary, appended bytes only, a missing file waited for, truncation and
// rotation start a new history, older chunks decoded on demand, read-only. The poll is the guard: watch is off here.
import { chmodSync, renameSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { TurnChange } from '@factory-floor/chat-model/api'
import { isHistoryChanged } from '@factory-floor/chat-model/paging'
import type { TranscriptRef } from '@factory-floor/chat-model/reader'
import { claudeReader } from '@factory-floor/chat-reader-claude'

import { TranscriptFollower, type FollowReason } from '../src/follower.ts'
import { SID, assistantLine, claudeHome, cleanup, sleep, tempRoot, turnEndLine, turnLines, userLine, watchRejections } from './helpers.ts'

function follower(path: string, extra: { windowBytes?: number } = {}) {
  const seen: { reason: FollowReason; changes: readonly TurnChange[] }[] = []
  const events: string[] = []
  const ref: TranscriptRef = { harness: 'claude', path, sessionId: SID }
  const f = new TranscriptFollower({
    ref,
    reader: claudeReader,
    pollMs: 10_000,
    watch: false,
    ...extra,
    onChange: (reason, changes) => seen.push({ reason, changes }),
    onEvents: (evs) => events.push(...evs.map((e) => e.type)),
  })
  cleanup(() => f.stop())
  return { f, seen, events }
}

const texts = (turns: { parts: { kind: string; text?: string }[] }[]) =>
  turns.flatMap((t) => t.parts.filter((p) => p.kind === 'text').map((p) => p.text))

describe('TranscriptFollower', () => {
  it('loads the whole file when it fits the window, and tells the decoded events', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('List the files.', 'Two files.'))
    const { f, seen, events } = follower(path)
    f.start()
    await f.ready
    expect(seen.map((s) => s.reason)).toEqual(['open'])
    expect(texts(f.newest())).toEqual(['List the files.', 'Two files.'])
    expect(events).toContain('user/message')
    expect(f.info()).toMatchObject({ state: 'open', offset: statSync(path).size, windowStart: 0, opens: 1 })
  })

  it('reads only appended bytes, and a line split across two writes once it is whole', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('First.', 'One.'))
    const { f, seen } = follower(path)
    f.start()
    await f.ready
    const before = f.info().offset
    const line = userLine('Second prompt.')
    home.append(line.slice(0, 20))
    await f.poll()
    expect(seen).toHaveLength(1)
    expect(f.info().offset).toBe(before + 20)
    home.append(line.slice(20))
    await f.poll()
    const appended = seen.slice(1).flatMap((s) => s.changes)
    expect(seen.slice(1).every((s) => s.reason === 'append')).toBe(true)
    expect(appended.some((c) => c.verb === 'append' && texts(c.turns).includes('Second prompt.'))).toBe(true)
    home.append(assistantLine('Two.') + turnEndLine())
    await f.poll()
    expect(texts(f.newest())).toEqual(['First.', 'One.', 'Second prompt.', 'Two.'])
  })

  it('waits for a file that does not exist yet (Claude writes it at the first prompt)', async () => {
    const home = claudeHome()
    const { f, seen } = follower(home.path())
    f.start()
    await f.ready
    expect(f.info().state).toBe('waiting')
    expect(f.newest()).toEqual([])
    home.write(turnLines('Hello.', 'Hi.'))
    await f.poll()
    expect(seen.map((s) => s.reason)).toEqual(['open'])
    expect(texts(f.newest())).toEqual(['Hello.', 'Hi.'])
  })

  it('starts over on truncation with a new history id, and a cursor of the old one is refused', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('One.', 'A.') + turnLines('Two.', 'B.') + turnLines('Three.', 'C.'))
    const { f, seen } = follower(path)
    f.start()
    const { conversation } = await f.conversation('claude-jsonl', { limit: 1 }, () => 0)
    expect(conversation.cursor).toBeTruthy()
    const firstId = f.historyId()
    truncateSync(path, 0)
    writeFileSync(path, turnLines('Fresh.', 'New.'))
    await f.poll()
    expect(seen.map((s) => s.reason)).toEqual(['open', 'open'])
    expect(f.historyId()).not.toBe(firstId)
    expect(texts(f.newest())).toEqual(['Fresh.', 'New.'])
    const stale = await f.conversation('claude-jsonl', { before: conversation.cursor! }, () => 0).catch((e: unknown) => e)
    expect(isHistoryChanged(stale)).toBe(true)
  })

  it('starts over when another file is moved into place (rotation: a new dev or inode)', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('Old.', 'Old answer.'))
    const { f, seen } = follower(path)
    f.start()
    await f.ready
    const ino = f.info().ino
    const other = join(tempRoot(), 'next.jsonl')
    writeFileSync(other, turnLines('Rotated.', 'Rotated answer.'))
    renameSync(other, path)
    await f.poll()
    expect(f.info().ino).not.toBe(ino)
    expect(f.info().opens).toBe(2)
    expect(seen.map((s) => s.reason)).toEqual(['open', 'open'])
    expect(texts(f.newest())).toEqual(['Rotated.', 'Rotated answer.'])
  })

  it('tells a missing file after it was open, and picks it up again when it comes back', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('Here.', 'Yes.'))
    const { f, seen } = follower(path)
    f.start()
    await f.ready
    renameSync(path, `${path}.gone`)
    await f.poll()
    expect(f.info().state).toBe('waiting')
    expect(seen.at(-1)?.reason).toBe('missing')
    expect(f.newest()).toEqual([])
    renameSync(`${path}.gone`, path)
    await f.poll()
    expect(texts(f.newest())).toEqual(['Here.', 'Yes.'])
  })

  it('reads a window from the first line boundary inside it, never half a record', async () => {
    const home = claudeHome()
    const lines = turnLines('One.', 'A.') + turnLines('Two.', 'B.') + turnLines('Three.', 'C.')
    const path = home.write(lines)
    const size = statSync(path).size
    const windowBytes = Math.floor(size / 2)
    const { f } = follower(path, { windowBytes })
    f.start()
    await f.ready
    const start = f.info().windowStart
    expect(start).toBeGreaterThan(size - windowBytes)
    expect(lines.slice(start - 1, start)).toBe('\n')
    expect(f.info().unavailable).toBeNull()
    // the newest turns are there; the first prompt is not (it is older than the window)
    expect(texts(f.newest())).toContain('C.')
    expect(texts(f.newest())).not.toContain('One.')
  })

  it('decodes older chunks when a page reaches the first turn held, and pages back to the start', async () => {
    const home = claudeHome()
    let lines = ''
    for (let i = 1; i <= 8; i++) lines += turnLines(`Prompt ${i}.`, `Answer ${i}.`)
    const path = home.write(lines)
    const { f, seen } = follower(path, { windowBytes: Math.floor(statSync(path).size / 3) })
    f.start()
    const newest = await f.conversation('claude-jsonl', { limit: 2 }, () => 'rev')
    expect(newest.captured).toBe('rev')
    expect(texts(newest.conversation.turns)).toEqual(['Prompt 7.', 'Answer 7.', 'Prompt 8.', 'Answer 8.'])
    const shown: string[] = [...texts(newest.conversation.turns) as string[]]
    let cursor = newest.conversation.cursor
    for (let guard = 0; cursor && guard < 10; guard++) {
      const older = await f.conversation('claude-jsonl', { before: cursor, limit: 2 }, () => 0)
      shown.unshift(...texts(older.conversation.turns) as string[])
      cursor = older.conversation.cursor
    }
    expect(cursor).toBeNull()
    expect(shown.filter((t) => t.startsWith('Prompt'))).toEqual(Array.from({ length: 8 }, (_, i) => `Prompt ${i + 1}.`))
    expect(f.info().windowStart).toBe(0)
    // widening the server's window is not news to a page that shows the newest turns
    expect(seen.some((s) => s.changes.some((c) => c.verb === 'prepend'))).toBe(false)
  })

  it('opens the transcript read-only: the file is never changed', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('Read me.', 'Read.'))
    const before = statSync(path)
    const { f } = follower(path)
    f.start()
    await f.ready
    await f.poll()
    await f.stop()
    const after = statSync(path)
    expect([after.size, after.mtimeMs, after.mode]).toEqual([before.size, before.mtimeMs, before.mode])
  })

  it('a first load that throws is logged and leaves no unhandled rejection (the floor exits on one)', async () => {
    const rejections = watchRejections()
    const home = claudeHome()
    const path = home.write(turnLines('One.', 'A.'))
    const lines: string[] = []
    const broken = { ...claudeReader, createDecoder: () => { throw new Error('the decoder broke') } }
    const f = new TranscriptFollower({
      ref: { harness: 'claude', path, sessionId: SID }, reader: broken, pollMs: 10_000, watch: false,
      onChange: () => {}, log: (line) => lines.push(line),
    })
    cleanup(() => f.stop())
    f.start()
    await f.ready
    await sleep(20)
    expect(rejections).toEqual([])
    expect(lines.some((line) => line.includes('the decoder broke'))).toBe(true)
  })

  it.skipIf(process.getuid?.() === 0)('logs a read that keeps failing once, not at every poll, and says when it reads again', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('One.', 'A.'))
    chmodSync(path, 0o000)
    const lines: string[] = []
    const f = new TranscriptFollower({
      ref: { harness: 'claude', path, sessionId: SID }, reader: claudeReader, pollMs: 10_000, watch: false,
      onChange: () => {}, log: (line) => lines.push(line),
    })
    cleanup(() => f.stop())
    f.start()
    await f.ready
    for (let i = 0; i < 5; i++) await f.poll().catch(() => {})
    expect(lines.filter((line) => line.includes('read failed'))).toHaveLength(1)
    chmodSync(path, 0o644)
    await f.poll()
    expect(texts(f.newest())).toEqual(['One.', 'A.'])
    expect(lines.filter((line) => line.includes('reads again'))).toHaveLength(1)
  })

  it('a stale cursor is the caller\'s error: refused, and not logged as a failed read', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('One.', 'A.') + turnLines('Two.', 'B.'))
    const lines: string[] = []
    const f = new TranscriptFollower({
      ref: { harness: 'claude', path, sessionId: SID }, reader: claudeReader, pollMs: 10_000, watch: false,
      onChange: () => {}, log: (line) => lines.push(line),
    })
    cleanup(() => f.stop())
    f.start()
    const stale = await f.conversation('claude-jsonl', { before: 'not-a-cursor-of-this-history' }, () => 0).catch((e: unknown) => e)
    expect(isHistoryChanged(stale)).toBe(true)
    await f.poll()
    expect(lines).toEqual([])
  })

  it('reads nothing once stopped', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('One.', 'A.'))
    const { f, seen } = follower(path)
    f.start()
    await f.ready
    await f.stop()
    home.append(turnLines('Two.', 'B.'))
    await f.poll()
    expect(seen).toHaveLength(1)
    expect(f.info().state).toBe('stopped')
  })
})
