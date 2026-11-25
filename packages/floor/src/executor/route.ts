// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/dshd-route.ts
// Changed: pairs are recipes (`selectRecipe`); `recipe` is the request field, `pair` an accepted alias; provider is the harness.
import type { Recipe } from '../machine.ts'

/** Resolve node requests to configured recipes. An unknown or ambiguous route never falls back to another harness. */
type Request = Readonly<Record<string, unknown>>
const named = (value: unknown, field: string): string | undefined => {
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string' || value.trim() !== value) throw new Error(`invalid ${field}: expected a nonempty selector`)
  return value
}

/**
 * The recipe a request runs under: `recipe` (or its alias `pair`) by name, else `fallbackRecipe` (alias `fallbackPair`), else
 * `defaultRecipe`; `model` and `effort` narrow the choice and must agree with a named recipe. `recipe` wins over `pair`.
 * @throws when the name is unknown, or the model/effort route is unknown or ambiguous.
 */
export function selectRecipe(recipes: Record<string, Recipe>, defaultRecipe: string, request: Request): { name: string; recipe: Recipe } {
  // As the workflow's `routeRecipe` reads a call, `recipe` wins over its alias when both are named.
  const explicit = named(request.recipe, 'recipe') ?? named(request.pair, 'pair')
  const model = named(request.model, 'model')
  const effort = named(request.effort, 'effort')
  const base = explicit ?? named(request.fallbackRecipe, 'fallbackRecipe') ?? named(request.fallbackPair, 'fallbackPair') ?? defaultRecipe
  const get = (name: string): Recipe => {
    const recipe = Object.hasOwn(recipes, name) ? recipes[name] : undefined
    if (!recipe) throw new Error(`unknown recipe ${name}`)
    return recipe
  }
  if (model === undefined && effort === undefined) return { name: base, recipe: get(base) }
  // Effort alone varies the default model, never the harness/model family.
  const family = model === undefined ? get(base) : undefined
  if (family && !family.model) throw new Error(`recipe ${base} does not declare model metadata for effort selection`)
  const matches = (recipe: Recipe): boolean => {
    const sameModel = model === undefined
      ? recipe.harness === family!.harness && recipe.model === family!.model
      : recipe.model === model || `${recipe.harness}/${recipe.model}` === model
    return sameModel && (effort === undefined || recipe.effort === effort)
  }
  if (explicit !== undefined) {
    const recipe = get(explicit)
    if (!matches(recipe)) throw new Error(`recipe ${explicit} does not match requested model/effort`)
    return { name: explicit, recipe }
  }
  const choices = Object.entries(recipes).filter(([, recipe]) => matches(recipe))
  const preferred = choices.find(([name]) => name === base)
  if (preferred) return { name: preferred[0], recipe: preferred[1] }
  if (choices.length !== 1) throw new Error(choices.length
    ? `ambiguous model/effort route (${choices.map(([name]) => name).sort().join(', ')}); specify agent({ recipe })`
    : `no configured recipe matches model ${model ?? family!.model} and effort ${effort ?? '(default)'}`)
  return { name: choices[0]![0], recipe: choices[0]![1] }
}
