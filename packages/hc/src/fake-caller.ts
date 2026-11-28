// Concept from devswha/ovis@741a7f1d server/herdr-core/core.fake.ts (behaviour notes only); no code taken, LINEAGE.md row mode concept
// Changed: an in-memory HcCaller stand-in for specs that answers doc, file, exec, machine, terminal, server and rpc.discover calls, opens events.subscribe so doc watches work, and refuses every other method; no framing, socket, transport or program model

import { readFileSync } from 'node:fs'
import {
  HcReplyError,
  type Channel,
  type ChannelHandlers,
  type ExecResult,
  type HcStreamMethod,
  type HelloInfo,
  type MachineView,
  type Terminal,
} from '@factory-floor/hc-client'
import type { HcCaller } from './adapter.ts'

export interface FakeCallerLogEntry {
  method: string
  params: Record<string, unknown> | undefined
}

const VERSION = '0.1.22'
const CORE = { id: 'fake-core', name: 'fake-core' }
const NAME_RE = /^[a-z0-9._-]{1,32}$/

const HELLO: HelloInfo = {
  version: VERSION,
  core: CORE,
  methods: [
    'hello',
    'server.status',
    'rpc.discover',
    'machine.list',
    'machine.connect',
    'terminal.run',
    'terminal.keys',
    'terminal.interrupt',
    'terminal.keep',
    'terminal.put',
    'terminal.wait',
    'terminal.read',
    'file.read',
    'file.write',
    'file.edit',
    'doc.get',
    'doc.set',
    'events.subscribe',
    'machine.exec',
  ],
  features: ['events', 'status'],
  keeps_running_after_logout: null,
}

/** An in-memory HcCaller for specs. Every call and open appends { method, params } to `log`. */
export class FakeHcCaller implements HcCaller {
  readonly log: FakeCallerLogEntry[] = []

  private readonly docs = new Map<string, { value: unknown; version: number }>()
  private readonly files = new Map<string, Uint8Array>()
  private readonly machines: MachineView[]
  private readonly terminals = new Map<string, Terminal>()
  /** what `terminal.read` gives for each terminal (a record's `screen` is hc's word for how exact that read is) */
  private readonly screens = new Map<string, string>()
  private readonly execHandlers: Array<{
    match: string | ((params: Record<string, unknown>) => boolean)
    result: ExecResult | ((params: Record<string, unknown>) => ExecResult)
  }> = []
  private readonly eventChannels = new Set<ChannelHandlers>()
  private nextTerminal = 1
  private nextChannel = 1
  private seq = 0
  private readonly started = Date.now()

  constructor(machines: MachineView[] = []) {
    this.machines = machines.map((machine) => ({ ...machine }))
  }

  // ---- configuration ----------------------------------------------------------------

  setFile(path: string, content: Uint8Array | string): void {
    this.files.set(path, typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content))
  }

  getFile(path: string): Uint8Array | undefined {
    return this.files.get(path)
  }

  setExec(match: string | ((params: Record<string, unknown>) => boolean), result: ExecResult | ((params: Record<string, unknown>) => ExecResult)): void {
    this.execHandlers.push({ match, result })
  }

  setMachines(machines: MachineView[]): void {
    this.machines.length = 0
    this.machines.push(...machines.map((machine) => ({ ...machine })))
  }

  addTerminal(partial: Partial<Terminal> & { address?: string }): Terminal {
    const address = partial.address ?? `t${this.nextTerminal++}`
    const terminal: Terminal = {
      address,
      argv: partial.argv ?? [],
      cols: partial.cols ?? 80,
      created_ms: partial.created_ms ?? Date.now(),
      cwd: partial.cwd ?? '/',
      labels: { ...(partial.labels ?? {}) },
      rows: partial.rows ?? 24,
      screen: partial.screen ?? 'exact',
      state: partial.state ?? 'live',
      turn: partial.turn ?? 0,
      ...(partial.name !== undefined ? { name: partial.name } : {}),
      ...(partial.exit_code !== undefined ? { exit_code: partial.exit_code } : {}),
      ...(partial.finished_ms !== undefined ? { finished_ms: partial.finished_ms } : {}),
      ...(partial.keep !== undefined ? { keep: partial.keep } : {}),
      ...(partial.parent !== undefined ? { parent: partial.parent } : {}),
      ...(partial.rm !== undefined ? { rm: partial.rm } : {}),
      ...(partial.reason !== undefined ? { reason: partial.reason } : {}),
      ...(partial.reported !== undefined ? { reported: partial.reported } : {}),
      ...(partial.signal !== undefined ? { signal: partial.signal } : {}),
      ...(partial.status !== undefined ? { status: partial.status } : {}),
      ...(partial.status_ms !== undefined ? { status_ms: partial.status_ms } : {}),
      ...(partial.template !== undefined ? { template: partial.template } : {}),
      ...(partial.title !== undefined ? { title: partial.title } : {}),
      ...(partial.first_message !== undefined ? { first_message: partial.first_message } : {}),
      ...(partial.foreground !== undefined ? { foreground: partial.foreground } : {}),
      ...(partial.notify !== undefined ? { notify: partial.notify } : {}),
      ...(partial.pid !== undefined ? { pid: partial.pid } : {}),
    }
    this.terminals.set(address, terminal)
    return terminal
  }

  setScreen(terminal: string, text: string): void {
    const found = this.findTerminal(terminal)
    if (!found) throw new HcReplyError('not_found', `no terminal ${terminal}`)
    this.screens.set(found.address, text)
  }

  /** Deliver a `doc` event to every open `events.subscribe` channel as one JSON-RPC line. */
  emitDocEvent(name: string, version: number, machine?: string): void {
    this.seq++
    const params: Record<string, unknown> = { type: 'doc', seq: this.seq, data: { name, version } }
    if (machine !== undefined) params.machine = machine
    const line = new TextEncoder().encode(`${JSON.stringify({ jsonrpc: '2.0', method: 'event', params })}\n`)
    for (const handlers of [...this.eventChannels]) handlers.onData(line)
  }

  // ---- HcCaller ---------------------------------------------------------------------

  async hello(): Promise<HelloInfo> {
    return { ...HELLO, methods: [...HELLO.methods], features: [...HELLO.features] }
  }

  async call(method: any, params?: any): Promise<any> {
    this.log.push({ method: String(method), params: this.logParams(params) })
    switch (String(method)) {
      case 'doc.get':
        return this.docGet(params)
      case 'doc.set':
        return this.docSet(params)
      case 'file.read':
        return this.fileRead(params)
      case 'file.write':
        return this.fileWrite(params)
      case 'file.edit':
        return this.fileEdit(params)
      case 'machine.exec':
        return this.machineExec(params)
      case 'machine.list':
        return { machines: [...this.machines] }
      case 'machine.connect':
        return this.machineConnect(params)
      case 'server.status':
        return this.serverStatus()
      case 'rpc.discover':
        return this.rpcDiscover()
      case 'terminal.run':
        return this.terminalRun(params)
      case 'terminal.keys':
        return this.terminalKeys(params)
      case 'terminal.interrupt':
        return this.terminalInterrupt(params)
      case 'terminal.keep':
        return this.terminalKeep(params)
      case 'terminal.put':
        return this.terminalPut(params)
      case 'terminal.wait':
        return this.terminalWait(params)
      case 'terminal.read':
        return this.terminalRead(params)
      default:
        throw new HcReplyError('unavailable', `${method} is unavailable`)
    }
  }

  async open(_method: any, params: any, handlers: ChannelHandlers): Promise<{ result: any; channel: Channel }> {
    this.log.push({ method: String(_method), params: this.logParams(params) })
    if (String(_method) !== 'events.subscribe') {
      throw new HcReplyError('unavailable', `${_method} is unavailable`)
    }
    const id = this.nextChannel++
    const channel: Channel = {
      id,
      automaticInput: false,
      write: () => {},
      writeAutomatic: () => {},
      resize: () => {},
      credit: () => {},
      focus: () => {},
      facts: () => {},
      close: async () => {
        this.eventChannels.delete(handlers)
      },
    }
    this.eventChannels.add(handlers)
    return { result: { channel: id, seq: this.seq, terminals: [] }, channel }
  }

  // ---- docs -------------------------------------------------------------------------

  private docGet(params: Record<string, unknown>): { value: unknown; version: number } {
    const name = params.name
    if (typeof name !== 'string') throw new HcReplyError('invalid_params', 'doc.get requires a string name')
    const stored = this.docs.get(name) ?? { value: null, version: 0 }
    return structuredClone({ value: stored.value, version: stored.version })
  }

  private docSet(params: Record<string, unknown>): { version: number } {
    const name = params.name
    if (typeof name !== 'string') throw new HcReplyError('invalid_params', 'doc.set requires a string name')
    const version = params.version
    if (typeof version !== 'number') throw new HcReplyError('invalid_params', 'doc.set requires a number version')
    const stored = this.docs.get(name) ?? { value: null, version: 0 }
    if (version !== stored.version) {
      throw new HcReplyError('conflict', `version conflict: have ${stored.version}, got ${version}`)
    }
    const next = stored.version + 1
    this.docs.set(name, { value: structuredClone(params.value ?? null), version: next })
    this.emitDocEvent(name, next)
    return { version: next }
  }

  // ---- files ------------------------------------------------------------------------

  private fileRead(params: Record<string, unknown>): { text: string; first: number; last: number; lines: number } {
    const path = params.path
    if (typeof path !== 'string') throw new HcReplyError('invalid_params', 'file.read requires a string path')
    const buf = this.files.get(path)
    if (!buf) throw new HcReplyError('not_found', `no such file: ${path}`)
    let text = new TextDecoder().decode(buf)
    if (text.endsWith('\n')) text = text.slice(0, -1)
    const all = text === '' ? [] : text.split('\n')
    const offset = typeof params.offset === 'number' ? params.offset : 1
    const start = Math.max(0, Math.min(offset - 1, all.length))
    const limit = typeof params.limit === 'number' ? params.limit : all.length
    const end = Math.min(all.length, start + Math.max(0, limit))
    const slice = all.slice(start, end)
    return { text: slice.join('\n'), first: start + 1, last: start + slice.length, lines: all.length }
  }

  private fileWrite(params: Record<string, unknown>): { bytes: number; path: string } {
    const path = params.path
    const data = params.data
    if (typeof path !== 'string' || typeof data !== 'string') {
      throw new HcReplyError('invalid_params', 'file.write requires a string path and base64 data')
    }
    const buf = Buffer.from(data, 'base64')
    this.files.set(path, new Uint8Array(buf))
    return { bytes: buf.byteLength, path }
  }

  private fileEdit(params: Record<string, unknown>): { bytes: number; path: string } {
    const path = params.path
    if (typeof path !== 'string') throw new HcReplyError('invalid_params', 'file.edit requires a string path')
    const buf = this.files.get(path)
    if (!buf) throw new HcReplyError('not_found', `no such file: ${path}`)
    const edits = params.edits
    if (!Array.isArray(edits)) throw new HcReplyError('invalid_params', 'file.edit requires an edits array')
    let text = new TextDecoder().decode(buf)
    for (const edit of edits) {
      const old = (edit as Record<string, unknown>)?.old
      const replacement = (edit as Record<string, unknown>)?.new
      if (typeof old !== 'string' || typeof replacement !== 'string') {
        throw new HcReplyError('invalid_params', 'each edit needs string old and new fields')
      }
      let count = 0
      let at = -1
      for (let i = text.indexOf(old); i !== -1; i = text.indexOf(old, i + 1)) {
        count += 1
        at = i
      }
      if (count !== 1) throw new HcReplyError('edit_failed', `edit old text occurs ${count} times`)
      text = text.slice(0, at) + replacement + text.slice(at + old.length)
    }
    const out = new TextEncoder().encode(text)
    this.files.set(path, out)
    return { bytes: out.byteLength, path }
  }

  // ---- exec -------------------------------------------------------------------------

  private machineExec(params: Record<string, unknown>): ExecResult {
    for (const handler of this.execHandlers) {
      const matches =
        typeof handler.match === 'string'
          ? params.line === handler.match || (Array.isArray(params.argv) && params.argv.join(' ') === handler.match)
          : handler.match(params)
      if (matches) {
        const result =
          typeof handler.result === 'function' ? (handler.result as (params: Record<string, unknown>) => ExecResult)(params) : handler.result
        return result
      }
    }
    throw new HcReplyError('spawn_failed', `no exec handler matches ${JSON.stringify(params)}`)
  }

  // ---- machines ---------------------------------------------------------------------

  private machineConnect(params: Record<string, unknown>): MachineView {
    const name = params.machine
    if (typeof name !== 'string') throw new HcReplyError('invalid_params', 'machine.connect requires a string machine')
    const machine = this.machines.find((m) => m.name === name)
    if (!machine) throw new HcReplyError('machine_unknown', `unknown machine "${name}"`)
    machine.state = 'connected'
    machine.why = null
    return machine
  }

  // ---- server -----------------------------------------------------------------------

  private serverStatus(): { core: { id: string; name: string }; finished: number; holders: never[]; live: number; pid: number; uptime_ms: number; version: string } {
    let live = 0
    let finished = 0
    for (const terminal of this.terminals.values()) {
      if (terminal.state === 'live') live += 1
      else finished += 1
    }
    return {
      version: VERSION,
      core: { ...CORE },
      pid: 4242,
      uptime_ms: Date.now() - this.started,
      live,
      finished,
      holders: [],
    }
  }

  private rpcDiscover(): unknown {
    const url = new URL('../../hc-client/schema/hc.openrpc.json', import.meta.url)
    return JSON.parse(readFileSync(url, 'utf8'))
  }

  // ---- terminals --------------------------------------------------------------------

  private terminalRun(params: Record<string, unknown>): unknown {
    const name = params.name
    if (name !== undefined && typeof name !== 'string') throw new HcReplyError('invalid_params', 'terminal.run name must be a string')
    if (name !== undefined && !NAME_RE.test(name)) {
      throw new HcReplyError('invalid_params', `invalid name ${JSON.stringify(name)}: 1-32 characters of [a-z0-9._-]`)
    }
    if (
      name !== undefined &&
      [...this.terminals.values()].some((terminal) => terminal.state === 'live' && terminal.name === name)
    ) {
      throw new HcReplyError('name_taken', `name ${JSON.stringify(name)} is taken by a live terminal`)
    }
    const size = params.size
    const address = `t${this.nextTerminal++}`
    const sizeFields = size !== null && typeof size === 'object' ? (size as Record<string, unknown>) : {}
    const cols = typeof sizeFields.cols === 'number' ? sizeFields.cols : 80
    const rows = typeof sizeFields.rows === 'number' ? sizeFields.rows : 24
    const terminal: Terminal = {
      address,
      argv: Array.isArray(params.argv) ? [...params.argv] : [],
      cols,
      created_ms: Date.now(),
      cwd: typeof params.cwd === 'string' ? params.cwd : '/',
      labels: params.labels !== null && typeof params.labels === 'object' ? { ...(params.labels as Record<string, string>) } : {},
      rows,
      screen: 'exact',
      state: 'live',
      turn: 0,
      ...(name !== undefined ? { name } : {}),
      ...(params.keep !== undefined ? { keep: params.keep === true } : {}),
      ...(typeof params.parent === 'string' ? { parent: params.parent } : {}),
    }
    this.terminals.set(address, terminal)
    if (params.wait === true) {
      return {
        ...terminal,
        output: '',
        wait: {
          terminal: address,
          ended: true,
          reason: 'exit',
          status: null,
          exit_code: null,
          signal: null,
          turn: 0,
          children: [],
          from: null,
        },
      }
    }
    return terminal
  }

  private terminalKeys(params: Record<string, unknown>): { turn: number; status: string | null } {
    const terminal = this.requireTerminal(params.terminal)
    return { turn: terminal.turn ?? 0, status: terminal.status?.state ?? null }
  }

  private terminalInterrupt(params: Record<string, unknown>): { key: string; outcome: string } {
    const terminal = this.requireTerminal(params.terminal)
    return { key: terminal.reported ? 'esc' : 'ctrl+c', outcome: 'stopped' }
  }

  private terminalKeep(params: Record<string, unknown>): Terminal {
    const terminal = this.requireTerminal(params.terminal)
    terminal.keep = params.keep === true
    return terminal
  }

  private terminalPut(params: Record<string, unknown>): { bytes: number; path: string } {
    const terminal = this.requireTerminal(params.terminal)
    const data = params.data
    if (typeof data !== 'string') throw new HcReplyError('invalid_params', 'terminal.put requires base64 data')
    const buf = Buffer.from(data, 'base64')
    return { bytes: buf.byteLength, path: `/tmp/${terminal.address}/${params.name}` }
  }

  private terminalWait(params: Record<string, unknown>): unknown {
    if (params.terminal === undefined && params.children === undefined) {
      throw new HcReplyError('needs_target', 'terminal.wait needs a terminal or children')
    }
    const terminal = this.findTerminal(String(params.terminal ?? null))
    return {
      terminal: params.terminal ?? null,
      ended: true,
      reason: 'exit',
      status: null,
      exit_code: null,
      signal: null,
      turn: terminal ? terminal.turn ?? 0 : 0,
      children: [],
      from: null,
    }
  }

  private terminalRead(params: Record<string, unknown>): { text: string; complete: boolean; how: string; why: string | null } {
    const terminal = this.requireTerminal(params.terminal)
    return { text: this.screens.get(terminal.address) ?? '', complete: true, how: 'history', why: null }
  }

  // ---- internals --------------------------------------------------------------------

  private findTerminal(addressOrName: string): Terminal | undefined {
    const byAddress = this.terminals.get(addressOrName)
    if (byAddress) return byAddress
    return [...this.terminals.values()].find((terminal) => terminal.state === 'live' && terminal.name === addressOrName)
  }

  private requireTerminal(addressOrName: unknown): Terminal {
    const found = this.findTerminal(String(addressOrName))
    if (!found) throw new HcReplyError('not_found', `no terminal ${addressOrName}`)
    if (found.state !== 'live') throw new HcReplyError('finished', `${addressOrName} has finished`)
    return found
  }

  private logParams(params: unknown): Record<string, unknown> | undefined {
    return params === undefined || params === null ? undefined : (params as Record<string, unknown>)
  }
}
