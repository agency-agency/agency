// The per-launch MCP configuration: one `orchestrator` stdio server running `agency mcp`, 0600 in a 0700 directory.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MCP_DIR, agencyCommand, mcpConfigFile, removeMcpConfig, writeMcpConfig, type McpConfig } from '../src/config.ts'

describe('writeMcpConfig', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
  const stateDir = () => { const dir = mkdtempSync(join(tmpdir(), 'mcp-config-')); dirs.push(dir); return dir }

  it('writes one orchestrator server running agency mcp, 0600 in a 0700 directory', async () => {
    const dir = stateDir()
    const file = await writeMcpConfig(dir, 'a-1', { command: '/opt/agency/bin/agency', env: { AGENCY_WORKER: 'fl-x-a1' } })
    expect(file).toBe(join(dir, MCP_DIR, 'a-1.json'))
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, MCP_DIR)).mode & 0o777).toBe(0o700)
    const config = JSON.parse(readFileSync(file, 'utf8')) as McpConfig
    expect(config).toEqual({ mcpServers: { orchestrator: { command: '/opt/agency/bin/agency', args: ['mcp'],
      env: { AGENCY_NODE: process.execPath, AGENCY_WORKER: 'fl-x-a1' } } } })
  })

  it('replaces the file of a relaunch in one rename and leaves no temporary file', async () => {
    const dir = stateDir()
    await writeMcpConfig(dir, 'a-1', { command: '/one/agency' })
    const file = await writeMcpConfig(dir, 'a-1', { command: '/two/agency' })
    expect((JSON.parse(readFileSync(file, 'utf8')) as McpConfig).mcpServers.orchestrator!.command).toBe('/two/agency')
    expect(readdirSync(join(dir, MCP_DIR))).toEqual(['a-1.json'])
    await removeMcpConfig(dir, 'a-1')
    expect(existsSync(file)).toBe(false)
    await removeMcpConfig(dir, 'a-1')
  })

  it('refuses an id that leaves the directory and a relative command', async () => {
    const dir = stateDir()
    expect(() => mcpConfigFile(dir, '../escape')).toThrow(/must be/)
    expect(() => mcpConfigFile(dir, '')).toThrow(/must be/)
    await expect(writeMcpConfig(dir, 'a-1', { command: 'agency' })).rejects.toThrow(/absolute/)
  })

  it('defaults to AGENCY_BIN, else this checkout\'s bin/agency', () => {
    expect(agencyCommand({ AGENCY_BIN: '/nix/store/x-agency/bin/agency' })).toBe('/nix/store/x-agency/bin/agency')
    expect(() => agencyCommand({ AGENCY_BIN: 'bin/agency' })).toThrow(/absolute/)
    const bin = agencyCommand({})
    expect(isAbsolute(bin) && bin.endsWith('/bin/agency') && existsSync(bin)).toBe(true)
  })
})
