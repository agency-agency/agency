// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/infra/commands.ts
// Changed: only the `gh`, `api` and `pages` helpers and the repository path guard, as a class over the floor's `Commands`; the repository and the gh command come from the Source's own config, the account from `gh api user`; the Feishu CLI dropped.
/** The GitHub CLI of whoever runs the floor, restricted to one repository. No sign-in, account store or token is handled here. */
import { z } from 'zod'
import { validItems, type Commands, type Tally } from './commands.ts'

/** Who the floor acts as on GitHub, and where. */
export interface Account { login: string; repository: string }

export class Github {
  /** @param repository - `owner/name`; every API path is confined to it. @param cli - the gh command, a name on PATH or an absolute path. */
  constructor(private readonly commands: Commands, readonly repository: string, readonly cli = 'gh',
    private readonly who: { login?: Promise<string> } = {}) {}
  withSignal(signal?: AbortSignal): Github { return signal ? new Github(this.commands.withSignal(signal), this.repository, this.cli, this.who) : this }
  /** Runs the gh command and parses its JSON output; callers should prefer `api`, which is restricted to the repository and validates output. */
  async gh<T>(args: string[]): Promise<T> { return JSON.parse(await this.commands.run(this.cli, args)) as T }
  /**
   * Calls the GitHub API on a path within the repository, validating JSON output when a schema is given or returning raw
   * CLI output (such as raw files or `--include` headers) when omitted.
   * @throws CliError with GitHub's HTTP status as `code` on failure.
   */
  async api<T>(schema: z.ZodType<T>, path: string, ...flags: string[]): Promise<T>
  async api(path: string, ...flags: string[]): Promise<string>
  async api<T>(schema: z.ZodType<T> | string, ...rest: string[]): Promise<T | string> {
    if (typeof schema === 'string') return this.commands.run(this.cli, ['api', this.path(schema), ...rest])
    const [path = '', ...flags] = rest
    return schema.parse(await this.gh(['api', this.path(path), ...flags]))
  }
  /** Fetches all pages of a GitHub API list within the repository, skipping items that fail schema validation. */
  async pages<T>(item: z.ZodType<T>, path: string, tally?: Tally): Promise<T[]> {
    const pages = z.array(z.array(z.unknown())).parse(await this.gh(['api', this.path(path), '--paginate', '--slurp']))
    return validItems(item, pages.flat(), tally)
  }
  /** The login of the account gh is signed in to, read once. */
  login(): Promise<string> {
    return this.who.login ??= this.gh(['api', 'user']).then(user => z.looseObject({ login: z.string() }).parse(user).login,
      (error: unknown) => { delete this.who.login; throw error })
  }
  async account(): Promise<Account> { return { login: await this.login(), repository: this.repository } }
  private path(path: string): string {
    if (/^\/|^[a-z]+:|(^|\/)\.\.?(\/|\?|$)/i.test(path)) throw new Error('GitHub calls are restricted to the configured repository')
    return path ? `repos/${this.repository}/${path}` : `repos/${this.repository}`
  }
}
