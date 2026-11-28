// The bridge between an MCP client and the floor's tools: an in-memory MCP client, the bridge, a real control socket in a
// temp dir whose `hello` and `tools.*` answer as the floor's control server does, and the floor's tool sets over the F5
// fixture's Store and Engine.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { ControlError, createControlServer, issueToken, type ControlServer } from '@agency/rpc'
import { Bridge, READ_ONLY_TOOLS, WHOAMI, type BridgeOptions } from '@factory-floor/mcp'
import { ALICE, SOURCE, message, restartableHost } from './fixture.ts'
import { WORKER_TOOLS, toolsHost, workerOf, type ToolsFixture } from './tools-host.ts'
import type { CallerIdentity, FloorTools } from '../src/runtime-types.ts'
import { readTool } from '../src/app/tools/tool.ts'
import { workflowTools, type WorkflowToolRuns } from '../src/sources/workflow-tools.ts'

const SETTINGS = { eval: { mode: 'auto' }, policy: { sources: { [SOURCE]: { allowed: [ALICE] } } } }
/** A tool the test floor never answers, to lose a call's answer. */
const HANG = 'orchestrator_hang'
/** A tool the test floor refuses as `unavailable`, as it refuses a call to a Source that is not running. */
const STOPPED = 'orchestrator_stopped'

interface Caller { token: string; identity: CallerIdentity }

/** The floor's end of the control socket, as the control server answers `hello` and `tools.*`. */
function floorSocket(path: string, tools: FloorTools, callers: Map<string, Caller>): Promise<ControlServer> {
  return createControlServer<CallerIdentity>({
    path,
    onHello: params => {
      const floor = { id: 'test-floor', version: '0.1.0' }
      if (params.terminal === undefined) return { identity: { role: 'person' }, result: { role: 'person', floor } }
      const known = callers.get(String(params.terminal))
      if (!known || params.token !== known.token) {
        throw new ControlError('forbidden', `terminal ${String(params.terminal)} is no worker of this floor`,
          { hint: 'only terminals the floor launched or adopted hold tools' })
      }
      return { identity: known.identity, result: { ...known.identity, floor } }
    },
    dispatch: (method, params, call) => {
      if (method === 'tools.list') {
        if (call.identity.role === 'person') throw new ControlError('forbidden', 'tools are for workers')
        return tools.list(call.identity)
      }
      if (method === 'tools.call') {
        const { name, arguments: args } = params as { name: string; arguments: unknown }
        if (name === HANG) return new Promise(() => {})
        if (name === STOPPED) throw new ControlError('unavailable', 'the workflow Source is not running on this floor')
        return tools.call(call.identity, name, args, call.connection.signal)
      }
      throw new ControlError('not_found', `no method ${method}`)
    },
  })
}

const names = (listing: { tools: { name: string }[] }) => listing.tools.map(item => item.name)
const textOf = (answer: unknown) => ((answer as CallToolResult).content[0] as { text: string }).text

describe('agency mcp bridge', () => {
  const cleanup: (() => Promise<void> | void)[] = []
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

  /** A floor with one started Ticket per name, its control socket, and its callers by terminal. */
  async function floor(...tickets: string[]) {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-'))
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }) })
    const host = restartableHost({ settings: SETTINGS })
    cleanup.push(() => host.remove())
    const made = tickets.map(id => {
      host.host.receive(message(id, `@floor please do ${id}`))
      return host.host.accept(`${SOURCE}:${id}`, { title: `Do ${id}`, name: `do-${id}` })
    })
    const t: ToolsFixture = toolsHost(host.host)
    cleanup.push(() => { t.stop() })
    const callers = new Map<string, Caller>()
    const tokenFile = async (terminal: string, identity: CallerIdentity) => {
      const issued = await issueToken(join(directory, 'tokens'), terminal)
      callers.set(terminal, { token: issued.token, identity })
      return issued.file
    }
    const path = join(directory, 'floor.sock')
    let server: ControlServer | undefined
    const up = async () => { server = await floorSocket(path, t.tools, callers) }
    const down = async () => { await server?.close(); server = undefined }
    cleanup.push(down)
    return { host, t, tickets: made, tokenFile, callers, path, up, down }
  }

  /** An MCP client on a bridge with `options`. */
  async function connect(options: Omit<BridgeOptions, 'version'>) {
    const bridge = new Bridge({ version: '0.1.0', retryMs: [20, 50], helloRetries: 0, ...options })
    const [clientSide, bridgeSide] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'spec', version: '0' })
    const changed = vi.fn()
    client.setNotificationHandler(ToolListChangedNotificationSchema, changed)
    await bridge.start(bridgeSide)
    await client.connect(clientSide)
    cleanup.push(async () => { await client.close(); await bridge.close() })
    return { client, bridge, changed }
  }

  it('lists the worker set for a worker, whose report reaches only its own Ticket', async () => {
    const f = await floor('a', 'b')
    await f.up()
    const [mine, other] = f.tickets
    const { client } = await connect({ socket: f.path, terminal: 't1', tokenFile: await f.tokenFile('t1', workerOf(mine!)) })
    const listed = await client.listTools()
    expect(names(listed)).toEqual(WORKER_TOOLS)
    expect(listed.tools.filter(item => item.annotations?.readOnlyHint).map(item => item.name)).toEqual(['orchestrator_read'])

    const named = await client.callTool({ name: 'orchestrator_report', arguments: { state: 'ready', summary: 'x', ticket_id: other!.id } })
    expect(named.isError).toBe(true)
    const done = await client.callTool({ name: 'orchestrator_report', arguments: { state: 'ready', summary: 'Did a.' } })
    expect(done.isError).toBeFalsy()
    expect(JSON.parse(textOf(done))).toMatchObject({ reported: true })
    const store = f.host.host.store
    expect(store.tickets.get(mine!.id)!.ended?.outcome).toBe('completed')
    expect(store.tickets.get(other!.id)!.ended).toBeUndefined()
    expect(store.tickets.get(other!.id)!.assignments.every(item => item.report === undefined)).toBe(true)
  })

  it('marks read-only only names the floor defines as tools', () => {
    // The bridge keeps these names itself (the floor's list carries no annotations): a rename here must fail this spec.
    const defined = [readTool('', async () => null).name, ...workflowTools({} as WorkflowToolRuns).map(item => item.name)]
    expect(defined).toEqual(expect.arrayContaining([...READ_ONLY_TOOLS]))
  })

  it('refuses a blocked report without human_action', async () => {
    const f = await floor('a')
    await f.up()
    const { client } = await connect({ socket: f.path, terminal: 't1', tokenFile: await f.tokenFile('t1', workerOf(f.tickets[0]!)) })
    const answer = await client.callTool({ name: 'orchestrator_report', arguments: { state: 'blocked', summary: 'Stuck.' } })
    expect(answer.isError).toBe(true)
    expect(textOf(answer)).toMatch(/human_action/)
    expect(f.host.host.store.tickets.get(f.tickets[0]!.id)!.assignments.at(-1)!.report).toBeUndefined()
  })

  it('gives an unknown terminal only whoami, which returns the refusal', async () => {
    const f = await floor('a')
    await f.up()
    await f.tokenFile('t1', workerOf(f.tickets[0]!))
    const { client } = await connect({ socket: f.path, terminal: 't7' })
    expect(names(await client.listTools())).toEqual([WHOAMI])
    const who = await client.callTool({ name: WHOAMI, arguments: {} })
    expect(who.isError).toBe(true)
    expect(textOf(who)).toMatch(/forbidden: terminal t7 is no worker of this floor \(only terminals/)
    const report = await client.callTool({ name: 'orchestrator_report', arguments: { state: 'ready', summary: 'x' } })
    expect(report.isError).toBe(true)
    expect(f.host.host.store.tickets.get(f.tickets[0]!.id)!.ended).toBeUndefined()
  })

  it('says hello again while the floor does not know the terminal yet, and lists its tools once it does', async () => {
    const f = await floor('a')
    await f.up()
    // The floor writes a launch's binding around the moment the harness starts its MCP servers: the first hello is early.
    const tokenFile = await f.tokenFile('t1', workerOf(f.tickets[0]!))
    const known = f.callers.get('t1')!
    f.callers.delete('t1')
    const { client, changed } = await connect({ socket: f.path, terminal: 't1', tokenFile, helloRetries: 50 })
    expect(names(await client.listTools())).toEqual([WHOAMI])
    f.callers.set('t1', known)
    await vi.waitFor(() => { expect(changed).toHaveBeenCalled() }, { timeout: 5000 })
    expect(names(await client.listTools())).toEqual(WORKER_TOOLS)
  })

  it('stops saying hello once its retries are spent, and is refused from then on', async () => {
    const f = await floor('a')
    await f.up()
    const { client, bridge } = await connect({ socket: f.path, terminal: 't9', helloRetries: 1 })
    const hellos = vi.spyOn(bridge as unknown as { connect(): Promise<unknown> }, 'connect')
    expect(names(await client.listTools())).toEqual([WHOAMI])
    // Its one retry spent, the bridge says hello only when the harness asks again: with retries every 20 to 50 ms, none follows.
    await new Promise(resolve => { setTimeout(resolve, 200) })
    const spent = hellos.mock.calls.length
    await new Promise(resolve => { setTimeout(resolve, 300) })
    expect(hellos).toHaveBeenCalledTimes(spent)
    const who = await client.callTool({ name: WHOAMI, arguments: {} })
    expect(textOf(who)).toMatch(/forbidden: terminal t9 is no worker of this floor/)
  })

  it('gives a terminal with a wrong token only whoami', async () => {
    const f = await floor('a')
    await f.up()
    await f.tokenFile('t1', workerOf(f.tickets[0]!))
    const stolen = await f.tokenFile('t2', workerOf(f.tickets[0]!))
    const { client } = await connect({ socket: f.path, terminal: 't1', tokenFile: stolen })
    expect(names(await client.listTools())).toEqual([WHOAMI])
  })

  it('gives a person only whoami, which names the person', async () => {
    const f = await floor()
    await f.up()
    const { client } = await connect({ socket: f.path })
    expect(names(await client.listTools())).toEqual([WHOAMI])
    const who = await client.callTool({ name: WHOAMI, arguments: {} })
    expect(who.isError).toBeFalsy()
    expect(JSON.parse(textOf(who))).toMatchObject({ role: 'person', tools: [], none: 'forbidden: tools are for workers' })
  })

  it('waits for a floor that is not up yet, then tells the client its tools changed', async () => {
    const f = await floor('a')
    const { client, changed } = await connect({ socket: f.path, terminal: 't1', tokenFile: await f.tokenFile('t1', workerOf(f.tickets[0]!)) })
    expect(names(await client.listTools())).toEqual([WHOAMI])
    const who = await client.callTool({ name: WHOAMI, arguments: {} })
    expect(textOf(who)).toMatch(/unavailable/)

    await f.up()
    await vi.waitFor(() => { expect(changed).toHaveBeenCalled() }, { timeout: 5000 })
    expect(names(await client.listTools())).toEqual(WORKER_TOOLS)
  })

  it('keeps the tools across a floor restart and refuses calls while the floor is away', async () => {
    const f = await floor('a')
    await f.up()
    const { client, changed } = await connect({ socket: f.path, terminal: 't1', tokenFile: await f.tokenFile('t1', workerOf(f.tickets[0]!)) })
    expect(names(await client.listTools())).toEqual(WORKER_TOOLS)

    await f.down()
    await vi.waitFor(async () => {
      const away = await client.callTool({ name: 'orchestrator_read', arguments: { resource: `ticket/${f.tickets[0]!.id}` } })
      expect(textOf(away)).toMatch(/The floor is unavailable .* Nothing was sent/)
    }, { timeout: 5000 })
    expect(names(await client.listTools())).toEqual(WORKER_TOOLS)

    await f.up()
    await vi.waitFor(async () => {
      const back = await client.callTool({ name: 'orchestrator_read', arguments: { resource: `ticket/${f.tickets[0]!.id}` } })
      expect(back.isError).toBeFalsy()
    }, { timeout: 5000 })
    expect(changed).not.toHaveBeenCalled()
  })

  it('says nothing was sent for a call that meets a connection closed before the bridge saw it go', async () => {
    const f = await floor('a')
    await f.up()
    const { client, bridge } = await connect({ socket: f.path, terminal: 't1', tokenFile: await f.tokenFile('t1', workerOf(f.tickets[0]!)) })
    expect(names(await client.listTools())).toEqual(WORKER_TOOLS)
    // An `unavailable` the floor itself answers is a refusal, in the floor's words.
    const refused = await client.callTool({ name: STOPPED, arguments: {} })
    expect(textOf(refused)).toBe('The floor refused orchestrator_stopped: unavailable: the workflow Source is not running on this floor')
    type Client = { close(): void; call(...args: unknown[]): Promise<unknown> }
    const inside = bridge as unknown as { link: { state: string; client: Client }; call(name: string, args: object, signal: AbortSignal): Promise<CallToolResult> }
    const read = () => inside.call('orchestrator_read', { resource: `ticket/${f.tickets[0]!.id}` }, new AbortController().signal)
    // The connection goes as the call is written, and the bridge learns it only on its next turn: the call is refused unsent.
    const gone = inside.link.client
    const write = gone.call.bind(gone)
    gone.call = (...args) => { gone.close(); return write(...args) }
    const answer = await read()
    expect(answer.isError).toBe(true)
    expect(textOf(answer)).toMatch(/The floor is unavailable .* Nothing was sent/)
    // A connection that went before a call is one the bridge has seen go: the call connects again and is carried out.
    await vi.waitFor(() => { expect(inside.link.state).toBe('up') }, { timeout: 5000 })
    inside.link.client.close()
    expect((await read()).isError).toBeFalsy()
  })

  it('reports a call whose answer was lost as possibly carried out', async () => {
    const f = await floor('a')
    await f.up()
    const { client } = await connect({ socket: f.path, terminal: 't1', tokenFile: await f.tokenFile('t1', workerOf(f.tickets[0]!)),
      callTimeoutMs: 200 })
    const lost = await client.callTool({ name: HANG, arguments: {} })
    expect(lost.isError).toBe(true)
    expect(textOf(lost)).toMatch(/No answer from the floor about orchestrator_hang .*it may have carried it out/)
  })
})
