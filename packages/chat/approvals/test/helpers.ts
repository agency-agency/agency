// Shared test helpers: short temp folders under /tmp, hubs that tell when a request is held or settled, and the relay
// run as Claude Code runs a command hook (its argv, the event on stdin, the answer on stdout).
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect } from 'vitest'

import { ApprovalHub, type ApprovalAdapter, type ApprovalHubOptions } from '../src/hub.ts'

const roots: string[] = []
const started: ApprovalHub[] = []
const children: ChildProcess[] = []

afterEach(() => {
  for (const hub of started.splice(0)) hub.stop()
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/**
 * A new folder under /tmp, never under $TMPDIR: a socket's path has at most 100 bytes here, and a long TMPDIR would
 * push the hub to its runtime-folder fallback, which the tests only ever point at a folder of their own.
 */
export function tempRoot(prefix = 'ffa-'): string {
  const root = realpathSync(mkdtempSync(join('/tmp', prefix)))
  roots.push(root)
  return root
}

export function track(hub: ApprovalHub): ApprovalHub {
  started.push(hub)
  return hub
}

/** A hub in a new folder, with no runtime-folder fallback unless asked, and promises for held and settled requests. */
export function hubWith(adapters: readonly ApprovalAdapter[], options: ApprovalHubOptions = {}, dir?: string) {
  const root = tempRoot()
  const waiting = new Map<string, () => void>()
  const settling = new Map<string, () => void>()
  /** each worker a request was answered or released for, in order */
  const released: string[] = []
  const hub = track(new ApprovalHub(dir ?? join(root, 'h'), adapters, {
    runtimeDir: null,
    log: () => undefined,
    ...options,
    onHeld: (worker) => { options.onHeld?.(worker); waiting.get(worker)?.() },
    onSettled: (worker) => { options.onSettled?.(worker); released.push(worker); settling.get(worker)?.() },
  }))
  const held = (worker: string) => new Promise<void>((resolve) => waiting.set(worker, resolve))
  const settled = (worker: string) => new Promise<void>((resolve) => settling.set(worker, resolve))
  return { hub, held, settled, released, root, dir: hub.dir }
}

export interface CommandHook { type?: string; command: string; args: string[]; timeout?: number }

/** The environment a relay child gets: no NODE_OPTIONS from the test runner, HOME as given. */
export function relayEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: process.env['HOME'] ?? '/tmp' }
  return { ...env, ...extra }
}

export interface Asked {
  child: ChildProcess
  /** the relay's stdout, stderr and exit code once it ends */
  done: () => Promise<{ stdout: string; stderr: string; code: number | null }>
  /** the answer it printed, parsed, or null for nothing printed; the exit must be 0 */
  answer: () => Promise<unknown>
}

/** Runs the hook command with `event` (JSON-encoded unless a string) on stdin, as Claude Code does. */
export function ask(hook: CommandHook, event: unknown, opts: { cwd?: string; env?: Record<string, string> } = {}): Asked {
  const child = spawn(hook.command, hook.args, { cwd: opts.cwd, env: opts.env ?? relayEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
  children.push(child)
  let stdout = ''
  let stderr = ''
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  child.stdin!.on('error', () => undefined)
  child.stdin!.end(typeof event === 'string' ? event : JSON.stringify(event))
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)))
  const done = async () => ({ code: await exited, stdout, stderr })
  const answer = async () => {
    const { code, stdout: out } = await done()
    expect(code).toBe(0)
    return out === '' ? null : JSON.parse(out) as unknown
  }
  return { child, done, answer }
}

/** The key the hook's launch file holds. */
export const keyOf = (hook: { args: string[] }): string => readFileSync(hook.args[hook.args.indexOf('--launch-file') + 1]!, 'utf8')

/** Settles within `ms` or says it did not: for a race between a held request and an answer printed at once. */
export const within = <T>(promise: Promise<T>, ms = 3_000): Promise<T | 'timeout'> =>
  Promise.race([promise, new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), ms))])

/** The JSONL fixtures recorded by Ovis on Claude Code 2.1.330 (MIT), one event per line. */
export const fixture = (name: string): Record<string, unknown>[] =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
