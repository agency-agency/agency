// The floor's host facts: what dsh-superagent-prototype@27e244b's `Deployment`, `Machine` and the dsh `Agent` type gave its
// modules, re-expressed for workers that run as hc terminals. `floor.jsonc` (F8) is read into a `Machine` once at start;
// `recipe.reload` swaps its `recipes` and `defaultRecipe` later (`floor-config.ts` `reloadRecipes`). `recipes.ts` (F9)
// checks the recipes and turns one into a worker's argv. Nothing here reads a file or the environment.

/** The person the floor works for: the sender a `direct` Trigger (`agency say`) carries, and who adopts workers. */
export interface Owner {
  /** The sender id the `direct` Source puts on a person's Trigger; listed as allowed in that Source's Policy part. */
  id: string
  /** A display name for cards and replies; the id when absent. */
  name?: string
}

/**
 * One way to run a worker as an hc terminal (F9 `recipes.ts` parses and checks it). `argv` (or a `template` that names a
 * shipped argv) may hold the placeholders `{brief}`, `{briefFile}`, `{sessionId}`, `{mcpConfig}`, `{worker}` and `{model}` (the recipe's own `model`).
 */
export interface Recipe {
  /** The agent harness the terminal runs, such as `claude` or `shell`; a node or a request may select a recipe by it. */
  harness: string
  /** A shipped argv by name, used when `argv` is absent. */
  template?: string
  argv?: string[]
  /** The worker's directory; absent: the Ticket's execution directory. Absolute. */
  cwd?: string
  /** Environment added for this recipe's workers. Recorded with the terminal: no secrets. */
  env: Record<string, string>
  /** Names copied from the floor's own environment; a credential-shaped name is refused by `recipes.ts`. */
  passEnv: string[]
  /** The model the harness is started with (an argv reads it as `{model}`), for exact routing by `selectRecipe`. */
  model?: string
  /** The reasoning effort the harness is started with, for routing by `selectRecipe`. */
  effort?: string
  /** Keep the terminal after its Ticket ended, whatever `removeEnded` says. */
  keep?: boolean
  /**
   * The worker starts in a git worktree of its own on a branch of the Ticket's name, of the repository the Ticket's directory
   * (its Trigger's `cwd`, else the recipe's, else the floor's) is in (`executor/checkout.ts`). Made through hc when the worker
   * launches, removed once the Ticket ended and its workers did, unless it holds uncommitted work or left its branch. Absent:
   * the worker starts in the directory itself.
   */
  worktree?: boolean
  /** Whether the harness reports its turn state over OSC 7501, so an idle turn is visible without polling. */
  reportsStatus: boolean
  /**
   * The program (argv[0]) is a promoted protocol step, `<protocol>/steps/<name>`, not a harness: its exit ends the
   * Assignment (exit 0: `ready` with its output tail; else `failed`), and nothing is typed into it (`executor/step.ts`).
   */
  step?: boolean
  /** Lines of a step's output its report carries (default 40). */
  tailLines?: number
  /** One line for a person reading the recipe list: when this recipe fits. */
  use_when: string
  /** One line for a person reading the recipe list: what to watch out for. */
  caveat: string
}

/**
 * The host facts every module reads: where state lives, the bounds the settings and assessments use, who owns the floor,
 * and the recipes workers run under. It replaces the donor's `Deployment` (accounts, repository) and `Machine`.
 */
export interface Machine {
  /** Directory of the database, briefs, tokens and MCP configs (`~/.agency/state/master/factory-floor` by default). */
  stateDir: string
  /**
   * How long the scheduled Source waits for its inbox lock to go stale, in milliseconds, so that a floor killed before its shutdown
   * does not block the next start; past that it reports a second reader, and 0 refuses at once. The state directory's lock is the
   * `store` plugin's own `lockWaitMs`.
   */
  lockWaitMs: number
  /** Largest saved prompt configuration, in characters. */
  promptMaxChars: number
  owner: Owner
  recipes: Record<string, Recipe>
  /** The recipe a Ticket runs under when its Trigger names none. */
  defaultRecipe: string
  /** Directory of a worker whose recipe and Ticket name none. Absolute. */
  cwd: string
  /** Environment added for every worker. Recorded with the terminal: no secrets. */
  env: Record<string, string>
  /** Names copied from the floor's environment into every worker. */
  passEnv: string[]
  /** The standing workers `agency up` keeps (`standing` in floor.jsonc); absent: none. */
  standing?: StandingWorker[]
}

/** A worker the floor keeps up with no Ticket: a named helper (`standing` in floor.jsonc). */
export interface StandingWorker {
  /** Its hc terminal name and `worker-binding:` key: 1–32 of `[a-z0-9-_.]`, never id-shaped. */
  name: string
  role: 'worker'
  /** The recipe it launches under. */
  recipe: string
  /** Its directory; absent: the recipe's, else the floor's `cwd`. Absolute. */
  cwd?: string
  /**
   * The argv that brings its recorded harness thread back (`{sessionId}` holds the thread id; the other placeholders as in
   * a recipe), such as `["claude", "--resume", "{sessionId}"]`. Absent: a lost terminal can only start fresh.
   */
  resume?: string[]
  /**
   * Whether the floor hands this worker the Assignments that run under its recipe, instead of launching a new terminal for
   * each (`app/standing-loan.ts`). Absent: it stays a helper that takes no Ticket.
   */
  takesTickets?: boolean
}

/** The host config file a floor started from, and its blocks as the floor runs them (`recipe.reload` reads it again). */
export interface LoadedConfig {
  /** The `floor.jsonc` path. */
  path: string
  /** Every top-level block as read at start; a reload replaces only `recipes` and `defaultRecipe`. */
  raw: Record<string, unknown>
}

/** What `recipe.reload` changed: the recipes and default recipe it swapped in, and the blocks it left for a restart. */
export interface RecipeReload {
  /** The file read. */
  path: string
  /** Every recipe name now, in the file's order. */
  recipes: string[]
  defaultRecipe: string
  /** The default before the reload, when it changed. */
  previousDefault?: string
  /** Recipe names the file added, removed, or changed in any field. */
  added: string[]
  removed: string[]
  changed: string[]
  /** Top-level blocks the file changed since the start that a reload does not apply (`standing`, `executor`, …). */
  notReloaded: string[]
  /** One line on what was and was not reloaded. */
  note: string
}
