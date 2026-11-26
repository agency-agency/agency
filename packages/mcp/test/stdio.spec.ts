// `agency mcp` as a harness starts it: the MCP configuration's command over stdio, reaching a control socket in a temp
// dir with the terminal id and launch token from its environment.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ControlError, createControlServer, issueToken, type ControlServer } from '@factory-floor/control'
import { mcpConfig } from '../src/config.ts'

describe('agency mcp over stdio', () => {
  const cleanup: (() => Promise<void> | void)[] = []
  afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

  it('says hello with HC_TERMINAL_ID and the token file, lists the caller\'s tools, proxies a call and logs its link to AGENCY_MCP_LOG', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-stdio-'))
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }) })
    const issued = await issueToken(join(directory, 'tokens'), 'a-1')
    const hellos: Record<string, unknown>[] = []
    const path = join(directory, 'floor.sock')
    const server: ControlServer = await createControlServer<string>({
      path,
      onHello: params => {
        hellos.push(params)
        if (params.terminal !== 't3' || params.token !== issued.token) throw new ControlError('forbidden', 'unknown terminal')
        return { identity: 't3', result: { role: 'worker', worker: 'fl-x-a1' } }
      },
      dispatch: (method, params) => {
        if (method === 'tools.list') {
          return { tools: [{ name: 'orchestrator_report', description: 'Report.', inputSchema: { type: 'object', properties: {} } }] }
        }
        if (method === 'tools.call') return { content: [{ type: 'text', text: JSON.stringify({ echoed: params }) }] }
        throw new ControlError('not_found', method)
      },
    })
    cleanup.push(() => server.close())

    const logFile = join(directory, 'mcp.log')
    const { command, args, env } = mcpConfig().mcpServers.orchestrator!
    const transport = new StdioClientTransport({ command, args, stderr: 'pipe', env: {
      PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env,
      AGENCY_FLOOR_SOCKET: path, AGENCY_FLOOR_TOKEN_FILE: issued.file, HC_TERMINAL_ID: 't3', AGENCY_MCP_LOG: logFile } })
    const client = new Client({ name: 'spec', version: '0' })
    await client.connect(transport)
    cleanup.push(() => client.close())

    expect((await client.listTools()).tools.map(item => item.name)).toEqual(['orchestrator_report'])
    const answer = await client.callTool({ name: 'orchestrator_report', arguments: { state: 'ready', summary: 'ok' } })
    expect(JSON.parse((answer.content as { text: string }[])[0]!.text)).toEqual(
      { echoed: { name: 'orchestrator_report', arguments: { state: 'ready', summary: 'ok' } } })
    expect(hellos).toEqual([{ terminal: 't3', token: issued.token }])
    // The link line a harness keeps to itself (its stderr) is also in AGENCY_MCP_LOG, a private file.
    expect(readFileSync(logFile, 'utf8')).toMatch(new RegExp(`^\\S+ agency mcp: connected to ${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} as worker: 1 tools$`, 'm'))
    expect(statSync(logFile).mode & 0o777).toBe(0o600)
  }, 60_000)
})
