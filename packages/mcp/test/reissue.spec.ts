// A standing worker's harness keeps one bridge for many Tickets: the floor issues its launch token again for each loan, and
// the bridge must say hello again with the new one, or its calls reach the floor as the Ticket before (measured on a real
// Claude Code standing worker: the second Ticket's report was refused as the first Ticket's). Self-contained: a bare control
// server whose hello names the Ticket its token was issued for.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { ControlError, createControlServer } from '@agency/rpc'
import { Bridge, WHOAMI } from '../src/bridge.ts'

describe('bridge token reissue', () => {
  const cleanup: (() => Promise<void> | void)[] = []
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

  /**
   * A bridge whose token file says `first`, and a client of it whose report answers who the floor took the caller for. The
   * floor knows `ticket-<n>` as that Ticket's worker and refuses any other token, as it refuses a standing helper.
   */
  async function setup(first = 'ticket-1') {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-reissue-'))
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }) })
    const tokenFile = join(directory, 'helper.token')
    const hellos: string[] = []
    const server = await createControlServer<string>({
      path: join(directory, 'floor.sock'),
      onHello: params => {
        const ticket = /^ticket-(\d)$/.exec(String(params.token))?.[1]
        hellos.push(String(params.token))
        if (!ticket) throw new ControlError('forbidden', 'a standing helper: it has no Ticket, so it has no control identity')
        return { identity: `ticket ${ticket}`, result: { role: 'worker', ticket } }
      },
      dispatch: (method, _params, call) => {
        if (method === 'tools.list') return { tools: [{ name: 'orchestrator_report', inputSchema: { type: 'object', properties: {} } }] }
        if (method === 'tools.call') return { content: [{ type: 'text', text: String(call.identity) }] }
        throw new ControlError('not_found', method)
      },
    })
    cleanup.push(() => server.close())
    const issue = (token: string) => { writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 }) }
    issue(first)
    const bridge = new Bridge({ socket: server.path, version: '0.1.0', terminal: 't1', tokenFile, tokenPollMs: 20, helloRetries: 0 })
    const [clientSide, bridgeSide] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'spec', version: '0' })
    let changed = 0
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changed++ })
    await bridge.start(bridgeSide)
    await client.connect(clientSide)
    cleanup.push(async () => { await client.close(); await bridge.close() })
    const report = async () => ((await client.callTool({ name: 'orchestrator_report', arguments: {} })) as CallToolResult).content as { text: string }[]
    const names = async () => (await client.listTools()).tools.map(tool => tool.name)
    return { tokenFile, hellos, issue, names, changed: () => changed, report: async () => (await report())[0]!.text }
  }

  it('shows a refused standing helper its Ticket\'s tools as soon as the token is issued for the Ticket, before any call', async () => {
    const { hellos, issue, names, changed, report } = await setup('helper')
    expect(await names()).toEqual([WHOAMI])
    expect(hellos.every(token => token === 'helper')).toBe(true)
    const refusedHellos = hellos.length
    // The floor lends the terminal: the harness hears its tools changed, with no call of its own to wake the bridge.
    issue('ticket-1')
    await vi.waitFor(() => { expect(changed()).toBe(1) }, { timeout: 3000, interval: 10 })
    expect(hellos.slice(refusedHellos)).toEqual(['ticket-1'])
    expect(await names()).toEqual(['orchestrator_report'])
    expect(await report()).toBe('ticket 1')
  }, 30_000)

  it('says hello again when the launch token file holds a new token, so a later Ticket\'s call is its own', async () => {
    const { tokenFile, hellos, issue, report } = await setup()
    expect(await report()).toBe('ticket 1')
    // The floor lends the terminal to the next Ticket: the same file, a new token.
    issue('ticket-2')
    expect(await report()).toBe('ticket 2')
    expect(hellos).toEqual(['ticket-1', 'ticket-2'])
    // An unchanged token keeps the link: no third hello.
    expect(await report()).toBe('ticket 2')
    // A file that cannot be read (the floor removes it, then writes the next) keeps the link too.
    rmSync(tokenFile)
    expect(await report()).toBe('ticket 2')
    expect(hellos).toHaveLength(2)
  }, 30_000)

  it('says hello once for calls that find the new token together, and answers each of them', async () => {
    const { hellos, issue, report } = await setup()
    expect(await report()).toBe('ticket 1')
    issue('ticket-2')
    // A harness calls tools in parallel: each reads the file, and only the first lets the old link go.
    expect(await Promise.all([report(), report(), report()])).toEqual(['ticket 2', 'ticket 2', 'ticket 2'])
    expect(hellos).toEqual(['ticket-1', 'ticket-2'])
  }, 30_000)
})
