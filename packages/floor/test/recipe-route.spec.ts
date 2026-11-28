// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/dshd-route.spec.ts
// Changed: routes recipes (`selectRecipe`, `pair` as an alias) and covers recipes.ts: tunables, argv placeholders, the
// credential refusal and `recipe check` problems.
import { describe, expect, it } from 'vitest'
import type { Recipe } from '../src/machine.ts'
import { CREDENTIAL_ENV, DEFAULT_TUNABLES, executorTunables, finishArgv, passEnvOf, placeholdersOf, recipeArgv,
  recipeProblems, snapshotOf, workerPath } from '../src/executor/recipes.ts'
import { selectRecipe } from '../src/executor/route.ts'

const recipe = (overrides: Partial<Recipe> = {}): Recipe => ({ harness: 'claude', argv: ['claude'], env: {}, passEnv: [], reportsStatus: true,
  use_when: '', caveat: '', ...overrides })
const RECIPES: Record<string, Recipe> = {
  opus: recipe({ model: 'opus', effort: 'high' }),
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
  it('fills {model} from the recipe\'s own model, so a harness\'s model is written once', () => {
    const brief = { text: 'do it' }
    const claude = recipe({ model: 'opus', argv: ['claude', '{brief}', '--model', '{model}'] })
    expect(recipeArgv(claude, brief, { worker: 'w' })).toEqual(['claude', 'do it', '--model', 'opus'])
    // Another model in the config reaches the argv with no code change.
    expect(recipeArgv({ ...claude, model: 'sonnet' }, brief, { worker: 'w' }).at(-1)).toBe('sonnet')
    expect(() => recipeArgv(recipe({ argv: ['claude', '--model', '{model}'] }), brief, { worker: 'w' })).toThrow(/reads \{model\}, but names no model/)
    expect(recipeProblems('m', recipe({ argv: ['claude', '--model', '{model}'] }), { passEnv: [] })).toEqual(['m: argv reads {model}, but the recipe names no model'])
    expect(recipeProblems('m', claude, { passEnv: [] })).toEqual([])
  })
  it('says which PATH a worker starts with: an env PATH as written, else the floor\'s through passEnv without its store entries', () => {
    const floorEnv = { PATH: '/nix/store/abc-node/bin:/run/current-system/sw/bin' }
    const host = { env: {}, passEnv: ['PATH'] }
    // The floor's own PATH through passEnv loses its Nix store entries, as the executor's `inherited` drops them.
    expect(workerPath(host, recipe(), floorEnv)).toBe('/run/current-system/sw/bin')
    expect(workerPath({ env: {}, passEnv: [] }, recipe({ passEnv: ['PATH'] }), floorEnv)).toBe('/run/current-system/sw/bin')
    expect(workerPath(host, recipe(), { PATH: '/nix/store/abc-node/bin' })).toBeUndefined()
    // An env PATH is the worker's as written, a store entry included; the recipe's wins over the host's.
    expect(workerPath({ env: { PATH: '/nix/store/abc-node/bin' }, passEnv: ['PATH'] }, recipe(), floorEnv)).toBe('/nix/store/abc-node/bin')
    expect(workerPath({ env: { PATH: '/host/bin' }, passEnv: [] }, recipe({ env: { PATH: '/recipe/bin' } }), floorEnv)).toBe('/recipe/bin')
    // No env PATH and no passEnv PATH: the worker starts with none.
    expect(workerPath({ env: {}, passEnv: ['HOME'] }, recipe(), floorEnv)).toBeUndefined()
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
  it('gives a snapshot with env names only, and a recipe has no worker cap to declare', () => {
    expect(snapshotOf(RECIPES.opus!, ['claude', 'brief'], { PATH: '/bin', AGENCY_WORKER: 'w' })).toEqual({ argv: ['claude', 'brief'],
      env: ['AGENCY_WORKER', 'PATH'], model: 'opus', effort: 'high' })
  })
})
