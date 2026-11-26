// A headless Chromium driven over the DevTools protocol on a pipe (--remote-debugging-pipe: fd 3 in, fd 4 out, one
// JSON message per NUL), for the page run (plan P3 C11). A pipe and not a port: the browser listens on nothing.
//
// Why not the plan's `--dump-dom --screenshot --virtual-time-budget`: C8 measured that the virtual time budget never
// runs out while the page's EventSource is open, and that --dump-dom fires before the page's async render (it dumps the
// skeleton). Over the protocol the run waits for the rendered DOM itself, and it can type and click like a person.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

/**
 * The newest nix-store Chromium (`<hash>-chromium-<version>/bin/chromium`, version 100 or newer), or FF_E2E_CHROMIUM
 * when it names a file. Undefined when there is none.
 */
export function findChromium(env: NodeJS.ProcessEnv = process.env, store = '/nix/store'): string | undefined {
  const forced = env['FF_E2E_CHROMIUM']
  if (forced) return existsSync(forced) ? forced : undefined
  let names: string[]
  try { names = readdirSync(store) } catch { return undefined }
  const found: { name: string; version: number[] }[] = []
  for (const name of names) {
    const m = /^[0-9a-z]{32}-chromium-(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(name)
    if (!m) continue
    const version = m.slice(1).map(Number)
    if ((version[0] ?? 0) < 100 || !existsSync(join(store, name, 'bin', 'chromium'))) continue
    found.push({ name, version })
  }
  found.sort((a, b) => {
    for (let i = 0; i < 4; i++) {
      const d = (b.version[i] ?? 0) - (a.version[i] ?? 0)
      if (d !== 0) return d
    }
    return 0
  })
  return found[0] ? join(store, found[0].name, 'bin', 'chromium') : undefined
}

export interface CdpEvent { method: string; params: Record<string, unknown>; sessionId?: string }

interface Waiting { resolve(v: unknown): void; reject(e: Error): void; method: string; timer: ReturnType<typeof setTimeout> }

/** The protocol over the browser's pipe: send() a command (optionally to a page session), on() its events. */
export class Cdp {
  #next = 1
  readonly #waiting = new Map<number, Waiting>()
  readonly #listeners = new Set<(e: CdpEvent) => void>()
  readonly #out: Writable
  #buffer = Buffer.alloc(0)
  #closed: string | null = null

  constructor(out: Writable, input: Readable) {
    this.#out = out
    input.on('data', (chunk: Buffer) => this.#feed(chunk))
    input.on('close', () => this.#fail('the browser closed its pipe'))
    input.on('error', (error: Error) => this.#fail(`pipe error: ${error.message}`))
    out.on('error', (error: Error) => this.#fail(`pipe error: ${error.message}`))
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 15_000): Promise<T> {
    if (this.#closed) return Promise.reject(new Error(`${method}: ${this.#closed}`))
    const id = this.#next++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id)
        reject(new Error(`${method}: no answer in ${timeoutMs} ms`))
      }, timeoutMs)
      this.#waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, method, timer })
      this.#out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`)
    })
  }

  on(listener: (e: CdpEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #feed(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    for (;;) {
      const end = this.#buffer.indexOf(0)
      if (end < 0) return
      const text = this.#buffer.subarray(0, end).toString('utf8')
      this.#buffer = this.#buffer.subarray(end + 1)
      let msg: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string }
      try { msg = JSON.parse(text) } catch { continue }
      if (typeof msg.id === 'number') {
        const w = this.#waiting.get(msg.id)
        if (!w) continue
        this.#waiting.delete(msg.id)
        clearTimeout(w.timer)
        if (msg.error) w.reject(new Error(`${w.method}: ${msg.error.message ?? 'error'}`))
        else w.resolve(msg.result ?? {})
      } else if (typeof msg.method === 'string') {
        const ev: CdpEvent = { method: msg.method, params: msg.params ?? {}, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) }
        for (const l of this.#listeners) l(ev)
      }
    }
  }

  #fail(why: string): void {
    if (this.#closed) return
    this.#closed = why
    for (const [id, w] of this.#waiting) {
      clearTimeout(w.timer)
      w.reject(new Error(`${w.method}: ${why}`))
      this.#waiting.delete(id)
    }
  }
}

export interface Browser {
  child: ChildProcess
  cdp: Cdp
  version: string
  /** Asks the browser to close, then kills it if it is still there after `graceMs`. */
  close(graceMs?: number): Promise<void>
}

export interface LaunchOptions {
  executable: string
  userDataDir: string
  width: number
  height: number
  /** Where the browser's stderr goes (appended in memory, written at close). */
  logFile?: string
  env?: NodeJS.ProcessEnv
}

/** Starts headless Chromium with the protocol on a pipe; resolves once Browser.getVersion answers. */
export async function launchChromium(opts: LaunchOptions): Promise<Browser> {
  const args = [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
    '--no-default-browser-check', `--user-data-dir=${opts.userDataDir}`, `--window-size=${opts.width},${opts.height}`,
    '--remote-debugging-pipe', '--disable-background-networking', '--disable-sync', '--disable-component-update',
    '--disable-extensions', '--disable-default-apps', '--hide-scrollbars', '--mute-audio', '--password-store=basic',
    '--disable-features=Translate,MediaRouter,OptimizationHints', 'about:blank',
  ]
  const child = spawn(opts.executable, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], env: opts.env ?? process.env })
  const stderr: string[] = []
  let stderrBytes = 0
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (s: string) => {
    if (stderrBytes > 1024 * 1024) return
    stderrBytes += s.length
    stderr.push(s)
  })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const spawnError = new Promise<never>((_, reject) => child.once('error', reject))
  const out = child.stdio[3] as Writable
  const input = child.stdio[4] as Readable
  const cdp = new Cdp(out, input)
  const writeLog = (): void => {
    if (opts.logFile) {
      try { writeFileSync(opts.logFile, stderr.join('')) } catch { /* the log is a convenience */ }
    }
  }
  const close = async (graceMs = 5_000): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      try { await cdp.send('Browser.close', {}, undefined, graceMs) } catch { /* it may already be going */ }
      const timer = setTimeout(() => child.kill('SIGKILL'), graceMs)
      await exited
      clearTimeout(timer)
    }
    writeLog()
  }
  try {
    const v = await Promise.race([cdp.send<{ product?: string }>('Browser.getVersion', {}, undefined, 30_000), spawnError])
    return { child, cdp, version: v.product ?? 'unknown', close }
  } catch (error) {
    child.kill('SIGKILL')
    await Promise.race([exited, new Promise((r) => setTimeout(r, 2_000))])
    writeLog()
    const tail = stderr.join('').split('\n').filter((l) => l.trim() !== '').slice(-3).join(' | ')
    throw new Error(`${error instanceof Error ? error.message : String(error)}${tail ? ` (stderr: ${tail})` : ''}`)
  }
}

/** One page target of the browser, attached in flat mode. */
export class Page {
  readonly cdp: Cdp
  readonly sessionId: string

  private constructor(cdp: Cdp, sessionId: string) {
    this.cdp = cdp
    this.sessionId = sessionId
  }

  static async open(cdp: Cdp): Promise<Page> {
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string }[] }>('Target.getTargets')
    let targetId = targetInfos.find((t) => t.type === 'page')?.targetId
    if (!targetId) targetId = (await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })).targetId
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
    return new Page(cdp, sessionId)
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    return this.cdp.send<T>(method, params, this.sessionId, timeoutMs)
  }

  /** Events of this page's session. */
  on(listener: (e: CdpEvent) => void): () => void {
    return this.cdp.on((e) => { if (e.sessionId === this.sessionId) listener(e) })
  }

  /** Evaluates an expression in the page and returns its JSON value; a page exception throws. */
  async evaluate<T = unknown>(expression: string): Promise<T> {
    const r = await this.send<{ result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
      'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true },
    )
    if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'exception'}`)
    return r.result?.value as T
  }

  /** A real mouse click (move, press, release) at the middle of the first element matching `selector`. */
  async click(selector: string): Promise<void> {
    const at = await this.evaluate<{ x: number; y: number; disabled: boolean } | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return null
      el.scrollIntoView({ block: 'center' })
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: el.disabled === true }
    })()`)
    if (!at) throw new Error(`click: nothing matches ${selector}`)
    if (at.disabled) throw new Error(`click: ${selector} is disabled`)
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 })
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 })
  }

  /** Focuses the element and types `text` into it as text input (Input.insertText). */
  async type(selector: string, text: string): Promise<void> {
    const ok = await this.evaluate<boolean>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return false
      el.focus()
      return document.activeElement === el
    })()`)
    if (!ok) throw new Error(`type: cannot focus ${selector}`)
    await this.send('Input.insertText', { text })
  }

  /** A PNG of the whole page (up to `maxHeight` CSS pixels tall). */
  async screenshot(path: string, maxHeight = 4_000): Promise<{ width: number; height: number; bytes: number }> {
    const m = await this.send<{ cssContentSize?: { width: number; height: number }; cssLayoutViewport?: { clientWidth: number; clientHeight: number } }>('Page.getLayoutMetrics')
    const width = Math.ceil(m.cssLayoutViewport?.clientWidth ?? m.cssContentSize?.width ?? 1100)
    const height = Math.min(maxHeight, Math.ceil(Math.max(m.cssContentSize?.height ?? 0, m.cssLayoutViewport?.clientHeight ?? 0)))
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 },
    }, 30_000)
    const png = Buffer.from(data, 'base64')
    writeFileSync(path, png)
    return { width, height, bytes: png.length }
  }
}
