// A standing worker's harness keeps one bridge for many Tickets: the floor issues its launch token again for each loan, and
// the bridge must say hello again with the new one, or its calls reach the floor as the Ticket before (measured on a real
// Claude Code standing worker: the second Ticket's report was refused as the first Ticket's). Self-contained: a bare control
// server whose hello names the Ticket its token was issued for.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { ControlError, createControlServer } from '@agency/rpc'
import { Bridge } from '../src/bridge.ts'

describe('bridge token reissue', () => {
  const cleanup: (() => Promise<void> | void)[] = []
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

  it('says hello again when the launch token file holds a new token, so a later Ticket\'s call is its own', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-reissue-'))
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }) })
    const tokenFile = join(directory, 'helper.token')
    const hellos: string[] = []
    const server = await createControlServer<string>({
      path: join(directory, 'floor.sock'),
      onHello: params => {
        const ticket = /^ticket-(\d)$/.exec(String(params.token))?.[1]
        hellos.push(String(params.token))
        if (!ticket) throw new ControlError('forbidden', 'no Ticket for this token')
        return { identity: `ticket ${ticket}`, result: { role: 'worker', ticket } }
      },
      dispatch: (method, _params, call) => {
        if (method === 'tools.list') return { tools: [{ name: 'orchestrator_report', inputSchema: { type: 'object', properties: {} } }] }
        if (method === 'tools.call') return { content: [{ type: 'text', text: String(call.identity) }] }
        throw new ControlError('not_found', method)
      },
    })
    cleanup.push(() => server.close())
    writeFileSync(tokenFile, 'ticket-1\n', { mode: 0o600 })
    const bridge = new Bridge({ socket: server.path, version: '0.1.0', terminal: 't1', tokenFile })
    const [clientSide, bridgeSide] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'spec', version: '0' })
    await bridge.start(bridgeSide)
    await client.connect(clientSide)
    cleanup.push(async () => { await client.close(); await bridge.close() })
    const reply = async () => ((await client.callTool({ name: 'orchestrator_report', arguments: {} })) as CallToolResult).content as { text: string }[]

    expect((await reply())[0]!.text).toBe('ticket 1')
    // The floor lends the terminal to the next Ticket: the same file, a new token.
    writeFileSync(tokenFile, 'ticket-2\n', { mode: 0o600 })
    expect((await reply())[0]!.text).toBe('ticket 2')
    expect(hellos).toEqual(['ticket-1', 'ticket-2'])
    // An unchanged token keeps the link: no third hello.
    expect((await reply())[0]!.text).toBe('ticket 2')
    expect(hellos).toHaveLength(2)
  }, 30_000)
})
