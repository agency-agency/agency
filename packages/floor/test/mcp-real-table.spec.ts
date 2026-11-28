// The bridge on the real command table: the worker-only socket of the joined program answers the bridge's
// `hello` with the worker, its Ticket, Assignment and recipe, lists the worker's tools, and lands a report on the caller's
// own Ticket; a hello with the wrong token is refused, and the bridge then offers only its `whoami` tool.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { Bridge, WHOAMI } from '@factory-floor/mcp'
import { controlFloor, type ControlFixture } from '../../control/test/floor.ts'

let fx: ControlFixture | undefined
const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step()
  await fx?.close(); fx = undefined
})

async function bridgeTo(socket: string, terminal: string, token: string) {
  const directory = mkdtempSync(join(tmpdir(), 'mcp-real-'))
  cleanup.push(() => { rmSync(directory, { recursive: true, force: true }) })
  const tokenFile = join(directory, 'token')
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 })
  const bridge = new Bridge({ version: '0.1.0', socket, terminal, tokenFile, retryMs: [20, 50], helloRetries: 0 })
  const [clientSide, bridgeSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'spec', version: '0' })
  await bridge.start(bridgeSide)
  await client.connect(clientSide)
  cleanup.push(async () => { await client.close(); await bridge.close() })
  return client
}

const textOf = (answer: unknown) => ((answer as CallToolResult).content[0] as { text: string }).text

describe('agency mcp on the one command table', () => {
  it('says hello as the caller and reports on its own Ticket only', async () => {
    fx = await controlFloor()
    const mine = await fx.ticket('tidy the changelog', 'tidy-changelog')
    const theirs = await fx.ticket('rewrite the README', 'rewrite-readme')
    const w = await fx.worker(mine)
    const client = await bridgeTo(fx.control.workerPath, w.address, w.token)
    const listed = (await client.listTools()).tools.map(item => item.name)
    expect(listed).toContain('orchestrator_report')
    expect(listed).not.toContain(WHOAMI)
    // What hello answered is what the bridge knows of its caller (whoami answers it even when not listed).
    expect(JSON.parse(textOf(await client.callTool({ name: WHOAMI, arguments: {} }))))
      .toMatchObject({ role: 'worker', worker: w.name, ticket: mine.id, assignment: w.assignment, recipe: 'fake' })
    const named = await client.callTool({ name: 'orchestrator_report', arguments: { state: 'ready', summary: 'x', ticket_id: theirs.id } })
    expect(named.isError).toBe(true)
    const done = await client.callTool({ name: 'orchestrator_report', arguments: { state: 'ready', summary: 'Did it.' } })
    expect(done.isError).toBeFalsy()
    expect(JSON.parse(textOf(done))).toMatchObject({ reported: true })
    expect(fx.h.store.tickets.get(mine.id)!.ended?.outcome).toBe('completed')
    expect(fx.h.store.tickets.get(theirs.id)!.ended).toBeUndefined()
  })

  it('is refused with the wrong token, and then lists only its whoami tool', async () => {
    fx = await controlFloor()
    const mine = await fx.ticket()
    const w = await fx.worker(mine)
    const client = await bridgeTo(fx.control.workerPath, w.address, 'x'.repeat(43))
    expect((await client.listTools()).tools.map(item => item.name)).toEqual([WHOAMI])
  })
})
