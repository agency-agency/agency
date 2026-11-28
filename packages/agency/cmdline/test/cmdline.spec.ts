// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/boot/cmdline/tests/cmdline.spec.ts
// Changed: Ported to @agency/cmdline; cases tied to the previous parser library, Loader, and Include were replaced with node:util parseArgs cases; no file fixtures.

import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  exitOnStdinEnd,
  internals,
  parseCmdline,
  provideCmdline,
  type AppReady,
} from '../src/index.ts'

afterEach(() => {
  internals.stdin = process.stdin
  internals.stdout = process.stdout
  internals.stderr = process.stderr
})

/** In-memory stdin whose end edge and ended-before-bind state are controllable. */
class TestStdin extends EventEmitter {
  readableEnded = false

  end(): void {
    this.readableEnded = true
    this.emit('end')
  }
}

function syncAppReady(): AppReady {
  return {
    onReady(listener: () => void): () => void {
      listener()
      return () => {}
    },
  }
}

function committedAppReady(): { service: AppReady; commit(): void } {
  const listeners = new Set<() => void>()
  return {
    service: {
      onReady(listener: () => void): () => void {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    commit(): void {
      for (const listener of [...listeners]) listener()
      listeners.clear()
    },
  }
}

describe('provideCmdline', () => {
  it('freezes a snapshot of the host args, so later mutations of the caller array are invisible', () => {
    const ctx = new Context()
    const args = ['--resume', 'abc']
    provideCmdline(ctx, { args, exit: () => {} })
    args.push('--tampered')
    expect(ctx.get('cmdlineArgs')?.get()).toEqual(['--resume', 'abc'])
    expect(Object.isFrozen(ctx.get('cmdlineArgs')?.get())).toBe(true)
  })

  it('provides the host exit request as appExit', () => {
    const ctx = new Context()
    const exit = (code: number): void => void 0
    provideCmdline(ctx, { args: [], exit })
    expect(ctx.get('appExit')).toBe(exit)
  })

  it('provides appReady only when the host offers one', () => {
    const without = new Context()
    provideCmdline(without, { args: [], exit: () => {} })
    expect(without.get('appReady')).toBeUndefined()

    const withReady = new Context()
    const ready = syncAppReady()
    provideCmdline(withReady, { args: [], exit: () => {}, ready })
    expect(withReady.get('appReady')).toBe(ready)
  })
})

describe('exitOnStdinEnd', () => {
  it('requests bounded exit when stdin ends after binding', async () => {
    const ctx = new Context()
    const stdin = new TestStdin()
    const exits: number[] = []
    internals.stdin = stdin
    provideCmdline(ctx, { args: [], exit: code => exits.push(code), ready: syncAppReady() })
    exitOnStdinEnd(ctx, 'test.stdin')
    stdin.end()
    expect(exits).toEqual([0])
    await ctx.fiber.dispose()
  })

  it('removes the EOF listener on disposal so a later end requests nothing', async () => {
    const ctx = new Context()
    const stdin = new TestStdin()
    const exits: number[] = []
    internals.stdin = stdin
    provideCmdline(ctx, { args: [], exit: code => exits.push(code), ready: syncAppReady() })
    exitOnStdinEnd(ctx, 'test.stdin')
    await ctx.fiber.dispose()
    stdin.end()
    expect(exits).toEqual([])
  })

  it('exits when stdin ended before the listener was bound', async () => {
    const ctx = new Context()
    const stdin = new TestStdin()
    const exits: number[] = []
    stdin.readableEnded = true
    internals.stdin = stdin
    provideCmdline(ctx, { args: [], exit: code => exits.push(code), ready: syncAppReady() })
    exitOnStdinEnd(ctx, 'test.stdin')
    expect(exits).toEqual([])
    await Promise.resolve()
    expect(exits).toEqual([0])
    await ctx.fiber.dispose()
  })

  it('disposal cancels a queued ended-before-bind handler', async () => {
    const ctx = new Context()
    const stdin = new TestStdin()
    const exits: number[] = []
    let queued: (() => void) | undefined
    const queue = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((listener: () => void) => { queued = listener })
    stdin.readableEnded = true
    internals.stdin = stdin
    try {
      provideCmdline(ctx, { args: [], exit: code => exits.push(code), ready: syncAppReady() })
      exitOnStdinEnd(ctx, 'test.stdin')
      await ctx.fiber.dispose()
      queued?.()
      expect(exits).toEqual([])
    } finally {
      queue.mockRestore()
    }
  })

  it('waits for the launcher to commit successful startup after EOF', async () => {
    const ctx = new Context()
    const stdin = new TestStdin()
    const exits: number[] = []
    const ready = committedAppReady()
    internals.stdin = stdin
    provideCmdline(ctx, { args: [], exit: code => exits.push(code), ready: ready.service })
    exitOnStdinEnd(ctx, 'test.stdin')
    stdin.end()
    expect(exits).toEqual([])
    ready.commit()
    expect(exits).toEqual([0])
    await ctx.fiber.dispose()
  })

  it('throws without a launcher exit request', () => {
    internals.stdin = new TestStdin()
    expect(() => exitOnStdinEnd(new Context(), 'test.stdin')).toThrow('appExit')
  })

  it('throws without launcher startup readiness', () => {
    const ctx = new Context()
    internals.stdin = new TestStdin()
    provideCmdline(ctx, { args: [], exit: () => {} })
    expect(() => exitOnStdinEnd(ctx, 'test.stdin')).toThrow('appReady')
  })
})

describe('parseCmdline', () => {
  it('parses valid string options', () => {
    const ctx = new Context()
    provideCmdline(ctx, { args: ['--port', '8080'], exit: () => {} })
    const result = parseCmdline(ctx, { options: { port: { type: 'string' } } })
    expect(result?.values).toEqual({ port: '8080' })
    expect(result?.positionals).toEqual([])
  })

  it('parses boolean flags', () => {
    const ctx = new Context()
    provideCmdline(ctx, { args: ['--verbose'], exit: () => {} })
    const result = parseCmdline(ctx, { options: { verbose: { type: 'boolean' } } })
    expect(result?.values).toEqual({ verbose: true })
    expect(result?.positionals).toEqual([])
  })

  it('applies option defaults when the flag is absent', () => {
    const ctx = new Context()
    provideCmdline(ctx, { args: [], exit: () => {} })
    const result = parseCmdline(ctx, { options: { port: { type: 'string', default: '3000' } } })
    expect(result?.values.port).toBe('3000')
  })

  it('returns positionals when they are allowed', () => {
    const ctx = new Context()
    provideCmdline(ctx, { args: ['file.txt'], exit: () => {} })
    const result = parseCmdline(ctx, { options: {}, allowPositionals: true })
    expect(result?.values).toEqual({})
    expect(result?.positionals).toEqual(['file.txt'])
  })

  it('throws when no launcher provided the command line, rather than parsing nothing', () => {
    const ctx = new Context()
    expect(() => parseCmdline(ctx, { options: { port: { type: 'string', default: '9' } } })).toThrow('cmdlineArgs')
  })

  it('throws when no launcher provided the exit request, so a rejected invocation cannot leave the process running', () => {
    const ctx = new Context()
    ctx.provide('cmdlineArgs', { get: () => ['--bogus'] })
    let stderr = ''
    internals.stderr = { write: (chunk: string) => { stderr += chunk; return true } }
    expect(() => parseCmdline(ctx, { options: {} })).toThrow('appExit')
    expect(stderr).toBe('')
  })

  it('writes one stderr line, calls appExit(2), and returns undefined on a parse error', () => {
    const ctx = new Context()
    let stderr = ''
    internals.stderr = { write: (chunk: string) => { stderr += chunk; return true } }
    const exits: number[] = []
    provideCmdline(ctx, { args: ['--bogus'], exit: code => exits.push(code) })
    const result = parseCmdline(ctx, { options: {} })
    expect(result).toBeUndefined()
    expect(exits).toEqual([2])
    expect(stderr.split('\n')).toHaveLength(2)
  })
})
