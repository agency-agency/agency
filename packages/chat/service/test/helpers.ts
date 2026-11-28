// Test doubles for the chat service specs: a scripted hc (FakeHc), terminal records, a temp Claude config dir with a
// fake /proc, and Claude-shaped JSONL lines (synthetic text only, the shapes of reader-claude's fixtures).
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach } from 'vitest'

import type { HcEventLike, HcLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { transcriptPath } from '@factory-floor/chat-reader-claude'

const roots: string[] = []
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Runs after the test, before the temp folders go. */
export function cleanup(fn: () => unknown): void {
  cleanups.push(fn)
}

/** A new folder under /tmp (short paths: the approval hub's socket must fit in 100 bytes). */
export function tempRoot(prefix = 'ffc7-'): string {
  const root = realpathSync(mkdtempSync(join('/tmp', prefix)))
  roots.push(root)
  return root
}

export async function waitFor<T>(test: () => T | undefined | false | null, ms = 4_000, what = 'condition'): Promise<T> {
  const until = Date.now() + ms
  for (;;) {
    const v = test()
    if (v !== undefined && v !== false && v !== null) return v
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Node's unhandled rejections while a test runs (packages/boot/src/fail-loud.ts exits the floor on one). */
export function watchRejections(): unknown[] {
  const seen: unknown[] = []
  const on = (err: unknown) => { seen.push(err) }
  process.on('unhandledRejection', on)
  cleanup(() => { process.off('unhandledRejection', on) })
  return seen
}

type Handlers = Parameters<HcLike['subscribe']>[0]

export interface Call { method: string; params: Record<string, unknown>; opts?: { timeoutMs?: number } }

/** A scripted hc: records calls, answers through `answer`, and drives the subscription by hand. */
export class FakeHc implements HcLike {
  readonly calls: Call[] = []
  readonly handlers: Handlers[] = []
  seq = 0
  answer: (method: string, params: Record<string, unknown>) => unknown = () => ({})

  call<T = unknown>(method: string, params: Record<string, unknown> = {}, opts?: { timeoutMs?: number }): Promise<T> {
    this.calls.push({ method, params, ...(opts ? { opts } : {}) })
    return Promise.resolve().then(() => this.answer(method, params) as T)
  }

  subscribe(h: Handlers): () => void {
    this.handlers.push(h)
    return () => {
      const at = this.handlers.indexOf(h)
      if (at >= 0) this.handlers.splice(at, 1)
    }
  }

  snapshot(terminals: HcTerminalLike[], seq = ++this.seq): void {
    this.seq = seq
    for (const h of [...this.handlers]) h.snapshot(structuredClone(terminals), seq)
  }

  emit(type: string, terminal: string, data?: unknown): void {
    const ev: HcEventLike = { type, terminal, seq: ++this.seq, ...(data !== undefined ? { data: structuredClone(data) } : {}) }
    for (const h of [...this.handlers]) h.event(ev)
  }

  lost(why = 'connection closed'): void {
    for (const h of [...this.handlers]) h.lost?.(why)
  }

  status(terminal: string, state: string, extra: Record<string, unknown> = {}): void {
    this.emit('status', terminal, { status: { state, app: 'claude-code', ...extra }, records: {}, reported: true })
  }

  of(method: string): Call[] {
    return this.calls.filter((c) => c.method === method)
  }
}

/** A live terminal record as hc 0.1.22 gives it, running Claude by default. */
export function term(over: Partial<HcTerminalLike> = {}): HcTerminalLike {
  const cwd = (over.cwd as string | undefined) ?? '/work/proj'
  return {
    address: 't1',
    name: 'w1',
    cwd,
    argv: ['claude'],
    state: 'live',
    pid: 4242,
    labels: {},
    status: { state: 'idle', app: 'claude-code' },
    reported: true,
    turn: 0,
    foreground: { pid: 4242, name: 'claude', argv: ['claude'], cwd },
    ...over,
  }
}

export const SID = '11111111-2222-4333-8444-555555555555'
export const SID2 = '22222222-3333-4444-8555-666666666666'

/** A Claude config dir under a temp root, with a transcript path for a session in `cwd`. */
export function claudeHome(cwd = '/work/proj') {
  const root = tempRoot()
  const configDir = join(root, 'claude-config')
  mkdirSync(join(configDir, 'projects'), { recursive: true })
  const procRoot = join(root, 'proc')
  const path = (session = SID) => transcriptPath(configDir, cwd, session)
  return {
    root,
    configDir,
    procRoot,
    cwd,
    path,
    labels: (session = SID) => ({ 'floor.chat.harness': 'claude', 'floor.chat.session': session, 'floor.chat.config': configDir }),
    /** Writes (or replaces) a transcript. */
    write(lines: string, session = SID): string {
      const p = path(session)
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, lines)
      return p
    },
    append(lines: string, session = SID): void {
      appendFileSync(path(session), lines)
    },
    /** A fake /proc entry and Claude's sessions/<pid>.json naming `session` for `pid`. */
    process(pid: number, session: string): void {
      const dir = join(procRoot, String(pid))
      mkdirSync(dir, { recursive: true })
      const fields = Array.from({ length: 40 }, (_, i) => (i === 19 ? '777' : '0'))
      writeFileSync(join(dir, 'stat'), `${pid} (claude) ${fields.join(' ')}\n`)
      writeFileSync(join(dir, 'environ'), `CLAUDE_CONFIG_DIR=${configDir}\0HOME=${root}\0`)
      mkdirSync(join(configDir, 'sessions'), { recursive: true })
      writeFileSync(join(configDir, 'sessions', `${pid}.json`), JSON.stringify({ pid, kind: 'interactive', sessionId: session, procStart: '777', cwd }))
    },
  }
}

let uuids = 0
const iso = (t?: number | string) => typeof t === 'string' ? t : new Date(t ?? Date.now()).toISOString()

/** A person's prompt. */
export function userLine(text: string, at?: number | string, session = SID): string {
  const uuid = `u${++uuids}`
  return JSON.stringify({ type: 'user', uuid, timestamp: iso(at), sessionId: session, message: { role: 'user', content: text }, origin: { kind: 'human' }, permissionMode: 'default', promptId: `p-${uuid}` }) + '\n'
}

/** One assistant message (one content block); `stop` end_turn closes the answer. */
export function assistantLine(text: string, opts: { id?: string; at?: number | string; stop?: string | null; session?: string } = {}): string {
  const uuid = `a${++uuids}`
  const id = opts.id ?? `m${uuids}`
  const stop = opts.stop === undefined ? 'end_turn' : opts.stop
  return JSON.stringify({
    type: 'assistant', uuid, timestamp: iso(opts.at), requestId: `req-${id}`, sessionId: opts.session ?? SID,
    message: { id, model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 }, ...(stop ? { stop_reason: stop } : {}) },
  }) + '\n'
}

/** Claude's end-of-turn record. */
export function turnEndLine(at?: number | string, session = SID): string {
  return JSON.stringify({ type: 'system', subtype: 'turn_duration', uuid: `s${++uuids}`, timestamp: iso(at), sessionId: session, durationMs: 1000 }) + '\n'
}

/** One whole turn: prompt, answer, end. */
export function turnLines(prompt: string, answer: string, at?: number, session = SID): string {
  return userLine(prompt, at, session) + assistantLine(answer, { at, session }) + turnEndLine(at, session)
}
