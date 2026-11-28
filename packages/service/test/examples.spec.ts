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
/**
 * The brain's orchestrator tools: `brainTools` (packages/floor/src/app/tools/main.ts) and the workflow Source's tools. The
 * bridge offered exactly these 18 to the brain in tests/e2e/claude-brain.sh (`connected … as brain: 18 tools`).
 */
const BRAIN_TOOLS = ['read', 'route', 'eval', 'eval_read', 'eval_decide', 'reply', 'ticket_retry', 'ticket_request_status', 'ticket_note',
  'trigger_requeue', 'thread_unsubscribe', 'settings_save', 'policy_sync', 'prompts_save',
  'workflow_start', 'workflow_status', 'workflow_abort', 'workflow_trace'].map(name => `orchestrator_${name}`)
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

  it('is a floor config with the eight recipes, each one launchable as written', () => {
    expect(Object.keys(machine.recipes).sort()).toEqual(['chats-link-check', 'claude', 'claude-brain', 'codex', 'dsh', 'fake', 'opencode', 'shell'])
    expect(machine.recipes[machine.defaultRecipe]).toBeDefined()
    expect(executorTunables(raw)).toMatchObject({ resumeDelaySeconds: 300, idleNudgeMax: 2, infraAttempts: 5 })
    for (const [name, recipe] of Object.entries(machine.recipes)) {
      expect(recipeProblems(name, recipe, machine)).toEqual([])
      expect(recipe.use_when, name).not.toBe('')
      expect(recipe.caveat, name).not.toBe('')
      // {sessionId} fails every launch unless a floor/worker-launch listener (bundle-chat) sets one.
      expect(recipe.argv?.join(' ') ?? '', name).not.toContain('{sessionId}')
      // The floor drops /nix/store from the PATH it passes on, so each program is named by an absolute path.
      expect(recipe.argv?.[0], name).toMatch(/^\//)
    }
    expect(machine.recipes.claude!.argv).toContain('{mcpConfig}')
    // Claude's --allowedTools and --mcp-config take several values: a {brief} after them is read as one more (F21).
    const claudeArgv = machine.recipes.claude!.argv!
    const firstMany = claudeArgv.findIndex(arg => arg === '--allowedTools' || arg === '--mcp-config')
    expect(claudeArgv.indexOf('{brief}')).toBeGreaterThan(0)
    expect(claudeArgv.indexOf('{brief}')).toBeLessThan(firstMany)
    expect(machine.recipes.fake!.env).toHaveProperty('AGENCY_NODE')
    // The brain's recipe (F35): {brief} first too, the floor's MCP config, default permissions, and --allowedTools =
    // Read for its brief plus exactly the brain's orchestrator tools; no standing block is on in the example.
    const brain = machine.recipes['claude-brain']!.argv!
    expect(brain.indexOf('{brief}')).toBe(1)
    expect(brain).toContain('{mcpConfig}')
    expect(brain.slice(brain.indexOf('--permission-mode'), brain.indexOf('--permission-mode') + 2)).toEqual(['--permission-mode', 'default'])
    const allowed = brain[brain.indexOf('--allowedTools') + 1]!.split(',')
    expect(allowed[0]).toBe('Read')
    expect(allowed.slice(1).sort()).toEqual(BRAIN_TOOLS.map(name => `mcp__orchestrator__${name}`).sort())
    expect(machine.standing).toEqual([])
    // dsh on Gufo (H1): the fleet wrapper refuses `tui`; headless answers no approval prompt; the model row ships here.
    const dshArgv = machine.recipes.dsh!.argv!
    expect(dshArgv.slice(0, 4)).toEqual(['/run/current-system/sw/bin/env', 'DSH_KEY_SLOT=99', expect.stringMatching(/\/dsh$/), 'headless'])
    expect(dshArgv).not.toContain('tui')
    expect(dshArgv.join(' ')).toContain('--approval-policy never')
    const patch = dshArgv[dshArgv.indexOf('--patch') + 1]!
    expect(patch).toMatch(/\/packages\/service\/examples\/dsh-gufo\.patch\.yml$/)
    expect(readFileSync(example('dsh-gufo.patch.yml'), 'utf8')).toMatch(/id: agent-default-model\n {2}config:\n {4}model: qwen3\.8-flash-next\n {4}provider: gufo\n {4}reasoningEffort: !!js undefined/)
    expect(machine.recipes.dsh!.env).toHaveProperty('AGENCY_NODE')
    // opencode on Gufo (I3): `opencode run {brief}`, the shipped provider config (no key), its own XDG dirs, never a seat.
    const opencode = machine.recipes.opencode!
    expect(opencode.argv).toEqual([expect.stringMatching(/\/opencode$/), 'run', '{brief}'])
    const ocConfig = opencode.env!['OPENCODE_CONFIG']!
    expect(ocConfig).toMatch(/\/packages\/service\/examples\/opencode-gufo\.json$/)
    const shipped = JSON.parse(readFileSync(example('opencode-gufo.json'), 'utf8')) as Record<string, any>
    expect(shipped['model']).toBe(`gufo/${opencode.model}`)
    expect(shipped['provider']['gufo']['options']).toEqual({ baseURL: 'http://inference.example:8731/v1' })
    expect(JSON.stringify(shipped)).not.toMatch(/apiKey|token|secret|password/i)
    for (const kind of ['DATA', 'CONFIG', 'STATE', 'CACHE']) expect(opencode.env![`XDG_${kind}_HOME`]).toMatch(/\/agency-floor\/opencode\//)
    expect(JSON.stringify(opencode.env)).not.toMatch(/seats|\.local\/share\/opencode/)
    expect(opencode.env).toHaveProperty('AGENCY_NODE')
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
    expect(rows.map(row => row.id)).toEqual(['logger', 'timer', 'commands', 'commands-socket', 'storage', 'storage-json', 'agencies', 'agencies-commands',
      'inventory', 'store', 'hc', 'orchestrator', 'control', 'brain', 'source-direct',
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
