// The bridge's close: a call the floor is still answering gets its answer before the link goes, and a call that
// never answers does not hold the close forever. Self-contained: a bare control server, no floor.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { ControlError, createControlServer, type ControlServer } from '@agency/rpc'
import { Bridge, WHOAMI, type BridgeOptions } from '../src/bridge.ts'

const SLOW = 'slow'
const HANG = 'hang'

describe('bridge close', () => {
  const cleanup: (() => Promise<void> | void)[] = []
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

  /** The `tools.call` requests the floor received. */
  let calls = 0
  async function setup(options: Partial<BridgeOptions> = {}) {
    calls = 0
    const directory = mkdtempSync(join(tmpdir(), 'mcp-close-'))
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }) })
    const path = join(directory, 'floor.sock')
    const schema = { type: 'object', properties: {} }
    const server: ControlServer = await createControlServer({
      path,
      onHello: () => ({ identity: {}, result: { role: 'person' } }),
      dispatch: (method, params) => {
        if (method === 'tools.list') return { tools: [{ name: SLOW, inputSchema: schema }, { name: HANG, inputSchema: schema }, { name: 'orchestrator_read', inputSchema: schema }] }
        if (method === 'tools.call') {
          calls++
          const { name } = params as { name: string }
          if (name === HANG) return new Promise(() => {})
          return new Promise(resolve => setTimeout(() => { resolve({ content: [{ type: 'text', text: 'done' }] }) }, 150))
        }
        throw new ControlError('not_found', `no method ${method}`)
      },
    })
    cleanup.push(() => server.close())
    const bridge = new Bridge({ socket: path, version: '0.1.0', ...options })
    const [clientSide, bridgeSide] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'spec', version: '0' })
    await bridge.start(bridgeSide)
    await client.connect(clientSide)
    await client.listTools()
    cleanup.push(async () => { await client.close(); await bridge.close() })
    return { bridge, client }
  }

  it('lets a call in flight finish before the floor link is closed', async () => {
    const { bridge, client } = await setup()
    const call = client.callTool({ name: SLOW, arguments: {} })
    await new Promise(resolve => setTimeout(resolve, 30))
    await bridge.close()
    const answer = await call as CallToolResult
    expect(answer.isError).toBeFalsy()
    expect((answer.content[0] as { text: string }).text).toBe('done')
  })

  it('refuses a call that arrives while it closes, without sending it', async () => {
    const { bridge, client } = await setup()
    const first = client.callTool({ name: SLOW, arguments: {} })
    await new Promise(resolve => setTimeout(resolve, 30))
    const closing = bridge.close()
    const late = await client.callTool({ name: SLOW, arguments: {} }) as CallToolResult
    expect(late.isError).toBe(true)
    expect((late.content[0] as { text: string }).text).toBe('The bridge is closing. Nothing was sent.')
    expect(((await first as CallToolResult).content[0] as { text: string }).text).toBe('done')
    await closing
    expect(calls).toBe(1)
  })

  it('stops waiting for a call that never answers once closeWaitMs has passed', async () => {
    const { bridge, client } = await setup({ closeWaitMs: 100 })
    void client.callTool({ name: HANG, arguments: {} }).catch(() => undefined)
    await new Promise(resolve => setTimeout(resolve, 30))
    const started = Date.now()
    await bridge.close()
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('tells the harness what the server is for and marks the tools that only read', async () => {
    const { client } = await setup()
    // Model-visible text, pinned verbatim.
    expect(client.getInstructions()).toBe('The floor\'s own tools for this worker. Each acts on your own Ticket and the floor decides '
      + 'which you hold: call whoami to see who the floor takes this terminal to be and why a tool list is empty. A call that returns '
      + 'no answer may still have been carried out: read the current state with orchestrator_read before you repeat it.')
    const hints = Object.fromEntries((await client.listTools()).tools.map(item => [item.name, item.annotations?.readOnlyHint]))
    expect(hints).toEqual({ [SLOW]: undefined, [HANG]: undefined, orchestrator_read: true })
  })

  it('marks whoami as read-only too', async () => {
    const bridge = new Bridge({ socket: '/nonexistent/floor.sock', version: '0', retryMs: [1000, 1000] })
    const [clientSide, bridgeSide] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'spec', version: '0' })
    await bridge.start(bridgeSide)
    await client.connect(clientSide)
    cleanup.push(async () => { await client.close(); await bridge.close() })
    const listed = await client.listTools()
    expect(listed.tools.map(item => [item.name, item.annotations?.readOnlyHint])).toEqual([[WHOAMI, true]])
  })
})
