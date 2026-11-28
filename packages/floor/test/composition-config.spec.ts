/** `floor.jsonc` into the Machine (`src/floor-config.ts`): JSONC with comments, other parts' blocks kept, and every refusal named. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOCK_STALE_MS } from '@factory-floor/store'
import { FloorConfigError, RecipeReloadRefused, floorConfig, readFloorConfig, reloadRecipes } from '../src/floor-config.ts'

const recipe = { harness: 'claude', argv: ['claude', '{brief}'] }
const text = (value: Record<string, unknown>) => JSON.stringify({ owner: { id: 'tom' }, recipes: { claude: recipe }, defaultRecipe: 'claude', ...value })
const refusal = (value: Record<string, unknown>) => { try { floorConfig(text(value), '/state'); return '' } catch (error) {
  expect(error).toBeInstanceOf(FloorConfigError); return (error as Error).message } }

describe('floor.jsonc', () => {
  it('reads comments and trailing commas, fills the defaults and keeps the blocks other parts read', () => {
    const { machine, raw } = floorConfig(`{
      // who the floor works for
      "owner": { "id": "tom" },
      "recipes": { "claude": { "harness": "claude", "argv": ["claude"], "passEnv": ["LANG"], }, },
      "defaultRecipe": "claude",
      "executor": { "watchSeconds": 30 },
    }`, '/state')
    expect(machine).toEqual({ stateDir: '/state', lockWaitMs: expect.any(Number), promptMaxChars: 100_000,
      owner: { id: 'tom' }, recipes: { claude: { harness: 'claude', argv: ['claude'], env: {}, passEnv: ['LANG'], reportsStatus: false,
        use_when: '', caveat: '' } }, defaultRecipe: 'claude', cwd: expect.stringMatching(/^\//), env: {}, passEnv: [], standing: [] })
    expect(raw.executor).toEqual({ watchSeconds: 30 })
  })

  it('waits past the stale time for the inbox lock a killed floor left, so a quick restart reads its scheduled inbox', () => {
    // The scheduled Source waits this long for the lock before it reports a second reader and reads nothing until the next start.
    expect(floorConfig(text({}), '/state').machine.lockWaitMs).toBeGreaterThan(LOCK_STALE_MS)
  })

  it('refuses a recipe that still carries the retired maxWorkers by name: nothing limits workers now, delete the line', () => {
    const message = refusal({ recipes: { claude: { ...recipe, maxWorkers: 3 } } })
    expect(message).toContain('recipes.claude.maxWorkers')
    expect(message).toContain('retired')
    expect(message).toContain('no number limits how many workers run')
    expect(message).toContain('delete the line')
    expect(message).not.toContain('Unrecognized key')
  })

  it('refuses a credential-shaped passEnv name, a default naming no recipe, a recipe with no argv or template, and a relative cwd', () => {
    expect(refusal({ passEnv: ['ANTHROPIC_API_KEY'] })).toContain('ANTHROPIC_API_KEY looks like a credential')
    expect(refusal({ recipes: { claude: { ...recipe, passEnv: ['GH_TOKEN'] } } })).toContain('GH_TOKEN looks like a credential')
    expect(refusal({ defaultRecipe: 'codex' })).toContain('defaultRecipe codex names no recipe')
    expect(refusal({ recipes: { claude: { harness: 'claude' } } })).toContain('A recipe needs argv or a template')
    expect(refusal({ cwd: 'work' })).toContain('cwd: An absolute path')
    expect(refusal({ owner: {} })).toContain('owner.id')
  })

  it('refuses a standing worker with role brain: the floor has no brain', () => {
    expect(refusal({ standing: [{ name: 'brain', role: 'brain', recipe: 'claude' }] })).toContain('the floor has no brain')
  })

  it('names a JSONC syntax error with its offset', () => {
    expect(() => floorConfig('{ "owner": ', '/state', '/etc/floor.jsonc')).toThrow(/^\/etc\/floor\.jsonc is not JSONC: \w+ at offset \d+$/)
  })
})

describe('reloadRecipes', () => {
  it('refuses a file that drops a standing worker\'s recipe, and keeps the blocks it does not reload', () => {
    const directory = mkdtempSync(join(tmpdir(), 'floor-reload-'))
    try {
      const path = join(directory, 'floor.jsonc')
      const helper = { harness: 'claude', argv: ['claude'] }
      writeFileSync(path, text({ recipes: { claude: recipe, helper }, standing: [{ name: 'helper', role: 'worker', recipe: 'helper' }] }))
      const { machine, raw } = readFloorConfig(path, '/state')
      const file = { path, raw }
      writeFileSync(path, text({ recipes: { claude: recipe } }))
      let refused: unknown
      try { reloadRecipes(machine, file) } catch (error) { refused = error }
      expect(refused).toBeInstanceOf(RecipeReloadRefused)
      expect(refused).toMatchObject({ kind: 'invalid_params', data: { problems: ['the standing worker helper runs under recipe helper, which the file no longer has'] } })
      expect(Object.keys(machine.recipes)).toEqual(['claude', 'helper'])
      // standing changes in the file are named, not applied.
      writeFileSync(path, text({ recipes: { claude: recipe, helper: { ...helper, model: 'haiku' } }, standing: [] }))
      expect(reloadRecipes(machine, file)).toMatchObject({ changed: ['helper'], notReloaded: ['standing'] })
      expect(machine.standing).toEqual([{ name: 'helper', role: 'worker', recipe: 'helper' }])
      expect(machine.recipes.helper!.model).toBe('haiku')
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
