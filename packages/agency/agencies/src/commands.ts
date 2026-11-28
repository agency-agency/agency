// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/control/test/plugin.spec.ts
// Changed: New agencies-commands function plugin registering agencies.ls and agencies.show via ctx.effect.
import { readdir } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { CommandError, type TableResult } from '@agency/commands'
import type {} from './service.ts'

export const name = 'agencies-commands'
export const inject = ['agencies', 'commands'] as const

/**
 * Who may read the agencies: the person, whose home they are. A worker has no business there, so both rows refuse it (the
 * table's own role gate answers `forbidden`).
 */
const AGENCY_ROLES = ['person']

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

export function apply(ctx: Context): void {
  ctx.commands.register({
    name: 'agencies.ls',
    summary: 'List discovered agencies.',
    roles: AGENCY_ROLES,
    handler: async () => {
      const agencies = await ctx.agencies.list()
      return {
        columns: ['id', 'root'],
        rows: agencies.map((a) => [a.id, a.root]),
      } satisfies TableResult
    },
  })

  ctx.commands.register({
    name: 'agencies.show',
    summary: 'Show details of an agency.',
    roles: AGENCY_ROLES,
    params: {
      id: { type: 'string', required: true, positional: true, description: 'Agency id to look up.' },
    },
    handler: async (params) => {
      const id = params.id as string
      const agency = await ctx.agencies.get(id)
      if (!agency) {
        throw new CommandError('not_found', `agency "${id}" not found`)
      }
      const entries = await readdir(agency.dir, { withFileTypes: true }).catch((error: unknown) => {
        // Discovery found it a moment ago: a directory gone since is absent, any other failure is the agency's being unreadable.
        const code = (error as NodeJS.ErrnoException).code
        const absent = code === 'ENOENT' || code === 'ENOTDIR'
        throw new CommandError(absent ? 'not_found' : 'unavailable', `agency "${id}": cannot read ${agency.dir}: ${(error as Error).message}`, { cause: error })
      })
      const folders = entries
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
      return { id: agency.id, root: agency.root, dir: agency.dir, folders }
    },
  })
}
