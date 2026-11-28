// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/hc/src/service.ts
// Changed: Stripped to a stateless Agencies service over discoverAgencies; no connection, no feed, no ports.
import { canonicalizeWatchPath } from '@agency/paths'
import { type Context, Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { type Agency, type AgencyProblem, discoverAgencies } from './discover.ts'
import { agencyOf } from './ids.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agencies: Agencies
  }
}

export interface Config {
  home?: string
}

const config: Schema<Config> = Schema.object({
  home: Schema.string().description('Home directory for agency discovery; defaults to os.homedir().'),
})

export default class Agencies extends Service {
  static Config = config

  private readonly cfg: Config

  constructor(ctx: Context, config: Config) {
    super(ctx, 'agencies')
    this.cfg = config
  }

  async list(): Promise<readonly Agency[]> {
    const result = await discoverAgencies({ home: this.cfg.home })
    return result.agencies
  }

  async get(id: string): Promise<Agency | undefined> {
    const result = await discoverAgencies({ home: this.cfg.home })
    return result.agencies.find((a) => a.id === id)
  }

  /**
   * The agency that holds `targetPath`: where the path physically is, since discovery walks the real home and never
   * follows a symlink. So a path spelled through a symlinked home, or through a symlink into another agency, is
   * answered for its target. The path need not exist yet: its deepest existing ancestor is resolved and the missing rest
   * kept as written (`canonicalizeWatchPath`); a failure other than absence, such as a regular file as a parent, is thrown.
   */
  async of(targetPath: string): Promise<Agency | undefined> {
    const [result, target] = await Promise.all([discoverAgencies({ home: this.cfg.home }), canonicalizeWatchPath(targetPath)])
    return agencyOf(target, result.agencies)
  }

  async discover(): Promise<{ agencies: Agency[]; problems: AgencyProblem[]; unreadable: string[] }> {
    return discoverAgencies({ home: this.cfg.home })
  }
}

