// The chat page's buttons in a real browser (tests/e2e/chat-browser.sh) as a runtime spec, so `./check-runtime` runs it:
// `--fake` spends no subscription. A private hc core and floor with bundle-chat, fake-claude as the one worker, headless
// Chromium on /chat/<worker>: the page types and sends a prompt, then Interrupt, the confirm, Stop it, and the line reads
// Stopped once the stop mark is in the transcript (never the 'ended' fallback), and the snapshot holds its stop notice.
// This process is already inside ~/.local/bin/runtime-test, so the script runs its steps directly. The real-Claude run (no
// flag) is by hand only.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { findChromium } from '../../packages/chat/e2e/page/cdp.ts'

const script = fileURLToPath(new URL('./chat-browser.sh', import.meta.url))
const chromium = findChromium()

describe('the chat page in a browser, on a private floor with fake-claude', () => {
  it.skipIf(!chromium)('Interrupt asks, Stop it is clicked, and the line reads Stopped', async () => {
    const uid = process.getuid?.()
    expect(readFileSync('/proc/1/comm', 'utf8').trim()).toBe('bwrap')
    expect(process.env['XDG_RUNTIME_DIR']).toBe(`/run/user/${uid}`)
    expect(existsSync(`/run/user/${uid}/bus`)).toBe(false)
    const { code, err } = await new Promise<{ code: number | null; err: string }>((done) => {
      const child = spawn('bash', [script, '--fake'], { stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
      child.on('close', (exit) => { done({ code: exit, err }) })
    })
    expect(code, err.slice(-6000)).toBe(0)
    expect(err).toMatch(/ok {3}Interrupt asks first: Stop it \/ Keep going/)
    expect(err).toMatch(/ok {3}the line reads "Stopped\."/)
    // Stopped comes from the reader's stop mark, never the 'ended' fallback, and the snapshot holds the stop notice (L1).
    expect(err).toMatch(/ok {3}the line never took the 'ended' fallback: sending -> sent -> stopped/)
    expect(err).toMatch(/ok: the snapshot holds 1 stop notice\(s\)/)
    expect(err).toMatch(/^STEPS OK$/m)
  }, 300_000)
})
