// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/dshd-route.spec.ts
// Changed: routes recipes (`selectRecipe`, `pair` as an alias) and covers recipes.ts: tunables, argv placeholders, the
// credential refusal, CONWIP caps and `recipe check` problems.
import { describe, expect, it } from 'vitest'
import type { Recipe } from '../src/machine.ts'
import { CREDENTIAL_ENV, DEFAULT_TUNABLES, executorTunables, finishArgv, passEnvOf, placeholdersOf, recipeArgv, recipeCaps,
  recipeProblems, snapshotOf } from '../src/executor/recipes.ts'
import { selectRecipe } from '../src/executor/route.ts'

const recipe = (overrides: Partial<Recipe> = {}): Recipe => ({ harness: 'claude', argv: ['claude'], env: {}, passEnv: [], reportsStatus: true,
  use_when: '', caveat: '', ...overrides })
const RECIPES: Record<string, Recipe> = {
  opus: recipe({ model: 'opus', effort: 'high', maxWorkers: 2 }),
  'opus-low': recipe({ model: 'opus', effort: 'low' }),
  sonnet: recipe({ model: 'sonnet' }),
  shell: recipe({ harness: 'shell', argv: ['bash', '-lc', '{brief}'] }),
}

describe('selectRecipe', () => {
  it('takes the named recipe, its pair alias, then the fallback, then the default; recipe wins over pair', () => {
    expect(selectRecipe(RECIPES, 'sonnet', {}).name).toBe('sonnet')
    expect(selectRecipe(RECIPES, 'sonnet', { recipe: 'shell' }).name).toBe('shell')
    expect(selectRecipe(RECIPES, 'sonnet', { pair: 'opus' }).name).toBe('opus')
    expect(selectRecipe(RECIPES, 'sonnet', { recipe: 'shell', pair: 'opus' }).name).toBe('shell')
    expect(selectRecipe(RECIPES, 'sonnet', { fallbackRecipe: 'opus' }).name).toBe('opus')
  })
  it('routes by model and effort, and never falls back silently', () => {
    expect(selectRecipe(RECIPES, 'sonnet', { model: 'opus', effort: 'low' }).name).toBe('opus-low')
    expect(selectRecipe(RECIPES, 'opus', { effort: 'low' }).name).toBe('opus-low')
    expect(() => selectRecipe(RECIPES, 'sonnet', { recipe: 'nope' })).toThrow('unknown recipe nope')
    expect(() => selectRecipe(RECIPES, 'sonnet', { model: 'opus' })).toThrow(/ambiguous/)
    expect(() => selectRecipe(RECIPES, 'sonnet', { model: 'haiku' })).toThrow(/no configured recipe/)
    expect(() => selectRecipe(RECIPES, 'sonnet', { recipe: 'sonnet', model: 'opus' })).toThrow(/does not match/)
    expect(() => selectRecipe(RECIPES, 'sonnet', { recipe: ' opus' })).toThrow(/invalid recipe/)
  })
})

describe('recipes.ts', () => {
  it('reads the executor block of floor.jsonc, with defaults and a clear refusal', () => {
    expect(executorTunables({})).toEqual(DEFAULT_TUNABLES)
    expect(DEFAULT_TUNABLES).toMatchObject({ watchSeconds: 30, briefArgvMaxChars: 64_000, removeEnded: true, resumeDelaySeconds: 300,
      resumeMaxAgeHours: 24, uncertainWatchLimit: 10, idleNudgeSeconds: 600, idleNudgeMax: 2, infraAttempts: 5 })
    expect(executorTunables({ executor: { idleNudgeMax: 0, removeEnded: false } })).toMatchObject({ idleNudgeMax: 0, removeEnded: false })
    expect(() => executorTunables({ executor: { watchSeconds: 0 } })).toThrow(/executor\.watchSeconds/)
    expect(() => executorTunables({ executor: { pairs: {} } })).toThrow(/executor/)
  })
  it('fills argv placeholders, appends the brief when none names it, and leaves {sessionId} for the waterfall', () => {
    const brief = { text: '{"ticket_id":"x"}' }
    expect(recipeArgv(recipe(), brief, { worker: 'fl-x-a1' })).toEqual(['claude', '{"ticket_id":"x"}'])
    expect(recipeArgv(RECIPES.shell!, brief, { worker: 'w' })).toEqual(['bash', '-lc', '{"ticket_id":"x"}'])
    expect(recipeArgv(recipe({ argv: undefined, template: 'claude' }), brief, { worker: 'w' })).toEqual(['claude', '{"ticket_id":"x"}'])
    const filled = recipeArgv(recipe({ argv: ['claude', '--session-id', '{sessionId}', '--mcp-config', '{mcpConfig}', '--name={worker}'] }), brief,
      { worker: 'fl-x-a1', mcpConfig: '/state/mcp/fl-x-a1.json' })
    expect(filled).toEqual(['claude', '--session-id', '{sessionId}', '--mcp-config', '/state/mcp/fl-x-a1.json', '--name=fl-x-a1', '{"ticket_id":"x"}'])
    expect(finishArgv(filled, 'abc')[2]).toBe('abc')
    expect(() => finishArgv(filled, undefined)).toThrow(/no floor\/worker-launch listener set a session id/)
    expect(() => recipeArgv(recipe({ argv: ['x', '{briefFile}'] }), brief, { worker: 'w' })).toThrow(/briefFile/)
    expect(() => placeholdersOf(['{secret}'])).toThrow(/unknown placeholder \{secret\}/)
  })
  it('refuses credential-shaped passEnv names and reports every problem of a recipe', () => {
    expect(passEnvOf({ passEnv: ['HOME'] }, { passEnv: ['PATH', 'HOME'] })).toEqual(['HOME', 'PATH'])
    expect(() => passEnvOf({ passEnv: [] }, { passEnv: ['ANTHROPIC_API_KEY'] })).toThrow(/ANTHROPIC_API_KEY/)
    for (const name of ['GH_TOKEN', 'DB_PASSWORD', 'CLIENT_SECRET', 'api_key']) expect(CREDENTIAL_ENV.test(name)).toBe(true)
    expect(recipeProblems('ok', recipe(), { passEnv: [] })).toEqual([])
    const problems = recipeProblems('bad', recipe({ argv: ['x', '{nope}'], template: 't', cwd: 'rel', passEnv: ['MY_TOKEN'], env: { SECRET_X: '1' } }),
      { passEnv: [] }, ['claude'])
    expect(problems.join('\n')).toMatch(/both argv and a template[\s\S]*unknown placeholder[\s\S]*no template t[\s\S]*not an absolute path[\s\S]*MY_TOKEN[\s\S]*SECRET_X/)
  })
  it('gives the recipe caps of the CONWIP recipe axis and a snapshot with env names only', () => {
    expect(recipeCaps(RECIPES)).toEqual([['opus', 2]])
    expect(snapshotOf(RECIPES.opus!, ['claude', 'brief'], { PATH: '/bin', AGENCY_WORKER: 'w' })).toEqual({ argv: ['claude', 'brief'],
      env: ['AGENCY_WORKER', 'PATH'], model: 'opus', effort: 'high' })
  })
})
