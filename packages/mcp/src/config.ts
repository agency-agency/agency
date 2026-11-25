// The per-launch MCP configuration a harness reads through the recipe placeholder `{mcpConfig}` (for Claude Code,
// `--mcp-config {mcpConfig} --strict-mcp-config`): one stdio server, `orchestrator`, which runs `agency mcp` in the
// worker's terminal. The file holds no secret (the token stays in its own file), but it names the launch, so it is 0600
// in a 0700 directory like the tokens.

import { randomBytes } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { privateDir } from '@factory-floor/control'

/** The state-dir subdirectory that holds the MCP configs. */
export const MCP_DIR = 'mcp'
/** The server name a harness shows; Claude Code names its tools `mcp__orchestrator__<tool>`. */
export const MCP_SERVER = 'orchestrator'

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export interface McpConfigOptions {
  /** The absolute `agency` executable. Default: `$AGENCY_BIN`, else this checkout's `bin/agency`. */
  command?: string
  /**
   * Environment for the bridge on top of `AGENCY_NODE` (the node that runs the floor, so `agency mcp` starts without a
   * nix shell). Pass the worker's `workerEnv(...)` for a harness that does not hand its own environment to MCP servers.
   */
  env?: Record<string, string>
}

export interface McpConfig {
  mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>
}

/** `$AGENCY_BIN`, else the `bin/agency` of the checkout this module runs from. */
export function agencyCommand(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const explicit = env.AGENCY_BIN
  if (explicit !== undefined && explicit !== '') {
    if (!isAbsolute(explicit)) throw new Error(`AGENCY_BIN must be an absolute path: ${explicit}`)
    return explicit
  }
  const bin = fileURLToPath(new URL('../../../bin/agency', import.meta.url))
  if (!existsSync(bin)) throw new Error(`no agency executable at ${bin}; set AGENCY_BIN`)
  return bin
}

/** `<stateDir>/mcp/<id>.json`; the id pattern keeps the file inside the directory. */
export function mcpConfigFile(stateDir: string, id: string): string {
  if (!ID.test(id)) throw new Error(`MCP config id ${JSON.stringify(id)} must be [A-Za-z0-9._-], starting alphanumeric, at most 128 characters`)
  return join(stateDir, MCP_DIR, `${id}.json`)
}

/** The configuration `writeMcpConfig` writes. */
export function mcpConfig(options: McpConfigOptions = {}): McpConfig {
  const command = options.command ?? agencyCommand()
  if (!isAbsolute(command)) throw new Error(`the agency command must be an absolute path: ${command}`)
  return { mcpServers: { [MCP_SERVER]: { command, args: ['mcp'], env: { AGENCY_NODE: process.execPath, ...options.env } } } }
}

/**
 * Write the MCP configuration of launch `id` (an Assignment id or a standing worker's name) and return its path. A
 * relaunch under the same id replaces the file in one rename, so a harness never reads half of one.
 */
export async function writeMcpConfig(stateDir: string, id: string, options: McpConfigOptions = {}): Promise<string> {
  const file = mcpConfigFile(stateDir, id)
  const body = `${JSON.stringify(mcpConfig(options), null, 2)}\n`
  await privateDir(join(stateDir, MCP_DIR))
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try {
    await handle.writeFile(body, 'utf8')
  } finally {
    await handle.close()
  }
  try {
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
  return file
}

/** Remove the configuration of launch `id`, if there is one. */
export async function removeMcpConfig(stateDir: string, id: string): Promise<void> {
  await rm(mcpConfigFile(stateDir, id), { force: true })
}
