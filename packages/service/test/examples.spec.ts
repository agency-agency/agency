// The shipped examples stay true to the code that reads them: examples/floor.jsonc is a floor config every recipe of
// which can launch (no {sessionId}, which needs a launch listener this profile does not have), and the example profile
// composes over both bundles. bin/agency-service refuses, with exit 78 and before any boot, a host it cannot serve.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { executorTunables, floorConfig, recipeProblems } from '@factory-floor/floor'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const example = (path: string) => join(repo, 'packages', 'service', 'examples', path)

function exec(command: string, args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
    child.on('exit', code => { done({ code, out, err }) })
  })
}

const scratch: string[] = []
afterEach(() => { for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'ff-service-')); scratch.push(dir); return dir }

describe('examples/floor.jsonc', () => {
  const { machine, raw } = floorConfig(readFileSync(example('floor.jsonc'), 'utf8'), '/tmp/ff-state', 'examples/floor.jsonc')

  it('is a floor config with the four recipes, each one launchable as written, and the Claude recipe the default', () => {
    expect(Object.keys(machine.recipes).sort()).toEqual(['chats-link-check', 'claude', 'fake', 'shell'])
    expect(machine.defaultRecipe).toBe('claude')
    expect(machine.recipes[machine.defaultRecipe]).toBeDefined()
    expect(machine.standing).toEqual([])
    expect(executorTunables(raw)).toMatchObject({ resumeDelaySeconds: 300, idleNudgeMax: 2, infraAttempts: 5 })
    for (const [name, recipe] of Object.entries(machine.recipes)) {
      expect(recipeProblems(name, recipe, machine)).toEqual([])
      expect(recipe.use_when, name).not.toBe('')
      expect(recipe.caveat, name).not.toBe('')
      // {sessionId} fails every launch unless a floor/worker-launch listener (bundle-chat) sets one.
      expect(recipe.argv?.join(' ') ?? '', name).not.toContain('{sessionId}')
      // The floor drops /nix/store from the PATH it passes on, so each program is named by an absolute path.
      expect(recipe.argv?.[0], name).toMatch(/^\//)
      // No number of workers is declared by a recipe.
      expect(Object.keys(recipe), name).not.toContain('maxWorkers')
    }
    expect(machine.recipes.fake!.env).toHaveProperty('AGENCY_NODE')
    // No recipe is a brain's, and no standing worker is on in the example: nothing in the floor reads a brain.
    expect(Object.keys(machine.recipes).join(' ')).not.toMatch(/brain/)
    expect(machine.standing).toEqual([])
    // The Claude recipe: the harness in the Ticket's folder (no cwd of its own), every permission open, the floor's MCP
    // bridge and no other MCP server, the model from the recipe's own `model` (Opus), and no cap.
    const claude = machine.recipes.claude!
    expect(claude).toMatchObject({ harness: 'claude', model: 'opus', reportsStatus: true })
    expect(claude.cwd).toBeUndefined()
    expect(claude.argv).toEqual([expect.stringMatching(/\/claude$/), '{brief}', '--model', '{model}', '--dangerously-skip-permissions',
      '--mcp-config', '{mcpConfig}', '--strict-mcp-config'])
    // --mcp-config takes several values: a {brief} after it is read as one more (F21).
    expect(claude.argv!.indexOf('{brief}')).toBeLessThan(claude.argv!.indexOf('--mcp-config'))
    // Nothing keeps a tool list or a permission mode that would stop on a dialog.
    expect(claude.argv).not.toContain('--allowedTools')
    expect(claude.argv).not.toContain('--permission-mode')
    // Only the claude and the generic recipes remain: the brain's, codex, dsh and opencode examples are gone.
    for (const gone of ['claude-brain', 'codex', 'dsh', 'opencode']) expect(machine.recipes, gone).not.toHaveProperty(gone)
    // The step recipe runs a promoted protocol step (F33).
    expect(machine.recipes['chats-link-check']).toMatchObject({ step: true, argv: [expect.stringMatching(/\/steps\/link$/), '--check'] })
  })
})

describe('the example profile', () => {
  it('composes over bundle-core, bundle-base and bundle-web, with the scheduled and intent Sources on and the panel on 3182', async () => {
    const home = temp()
    const { code, out, err } = await exec(join(repo, 'bin', 'agency'), ['serve', '--profile', example('profile'), '--dump-config'],
      { PATH: process.env['PATH'] ?? '', AGENCY_NODE: process.execPath, AGENCY_FLOOR_HOME: home, HOME: home })
    expect(err).toBe('')
    expect(code).toBe(0)
    const rows = JSON.parse(out) as { id: string; name: string; disabled?: boolean; config?: unknown }[]
    expect(rows.map(row => row.id)).toEqual(['logger', 'timer', 'commands', 'commands-socket', 'storage', 'storage-json', 'agencies', 'agencies-commands', 'protocols',
      'inventory', 'store', 'hc', 'orchestrator', 'control', 'standing', 'source-direct',
      'workflow-engine', 'source-workflow', 'source-scheduled', 'source-intent', 'source-github', 'webserver', 'web'])
    expect(rows.find(row => row.id === 'source-scheduled')!.disabled).not.toBe(true)
    expect(rows.find(row => row.id === 'source-intent')!.disabled).not.toBe(true)
    expect(rows.find(row => row.id === 'source-github')!.disabled).toBe(true)
    expect(rows.find(row => row.id === 'webserver')!.config).toEqual({ host: '127.0.0.1', port: 3182 })
  }, 30_000)
})

describe('bin/agency-service', () => {
  const service = join(repo, 'bin', 'agency-service')

  it('exits 78 without booting when the unit names no floor config', async () => {
    const dir = temp()
    const { code, err } = await exec(service, [], { PATH: process.env['PATH'] ?? '', HOME: dir, AGENCY_NODE: process.execPath,
      FACTORY_FLOOR_CONFIG_DIR: join(dir, 'config'), FACTORY_FLOOR_STATE_DIR: join(dir, 'state'), FACTORY_FLOOR_WORK_DIR: join(dir, 'work') })
    expect(code).toBe(78)
    expect(err).toContain(`agency-service: no floor config at ${join(dir, 'config', 'floor.jsonc')}`)
  })

  it('exits 78 when its node is not an absolute executable', async () => {
    const dir = temp()
    writeFileSync(join(dir, 'floor.jsonc'), '{}')
    const { code, err } = await exec(service, [], { PATH: process.env['PATH'] ?? '', HOME: dir, AGENCY_NODE: 'node', FACTORY_FLOOR_CONFIG_DIR: dir })
    expect(code).toBe(78)
    expect(err).toContain('AGENCY_NODE must be an absolute path')
  })
})
