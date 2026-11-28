// The read side of an agency's protocols as four commands: protocol.ls, protocol.show, receipt.check, proposal.ls. Each is
// scoped to one agency by its id, as `agencies.show` is, and answers from files: nothing is written, run or filed.
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@agency/agencies'
import { CommandError, type TableResult } from '@agency/commands'
import { checkReceipts, isSegment, listProtocols, readProposals, showProtocol, type AgencyDir } from './read.ts'

export const name = 'protocols'
export const inject = ['agencies', 'commands'] as const

/** The person, whose home the agencies are: the same gate as `agencies.ls`. */
const ROLES = ['person']

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

const AGENCY = { type: 'string', required: true, positional: true, description: 'Agency id (see `agency agencies ls`).' } as const

export function apply(ctx: Context): void {
  async function agencyOf(params: Record<string, unknown>): Promise<AgencyDir> {
    const id = params.agency as string
    const agency = await ctx.agencies.get(id)
    if (!agency) throw new CommandError('not_found', `agency "${id}" not found`)
    return agency
  }

  async function protocolOf(agency: AgencyDir, params: Record<string, unknown>): Promise<string> {
    const protocol = params.protocol as string
    if (!isSegment(protocol)) throw new CommandError('invalid_params', `"${protocol}" is not a protocol name`)
    if (!(await showProtocol(agency, protocol))) throw new CommandError('not_found', `no protocol "${protocol}" in agency "${params.agency as string}"`)
    return protocol
  }

  ctx.commands.register({
    name: 'protocol.ls',
    summary: "List an agency's protocols and the newest receipt outcome of each.",
    roles: ROLES,
    params: { agency: AGENCY },
    handler: async (params) => {
      const protocols = await listProtocols(await agencyOf(params))
      return {
        columns: ['protocol', 'playbook', 'steps', 'workflows', 'receipts', 'latest', 'proposals', 'open'],
        rows: protocols.map((p) => [
          p.name,
          p.playbook,
          p.steps.length,
          p.workflows.length,
          p.receipts,
          p.latest ? `${p.latest.key}: ${p.latest.outcome ?? 'invalid first line'}` : '',
          p.proposals,
          p.openProposals,
        ]),
      } satisfies TableResult
    },
  })

  ctx.commands.register({
    name: 'protocol.show',
    summary: 'Show one protocol: its PLAYBOOK, steps with their hashes, workflows, versions and receipts.',
    roles: ROLES,
    params: {
      agency: AGENCY,
      protocol: { type: 'string', required: true, positional: true, description: 'Protocol name.' },
    },
    handler: async (params) => {
      const agency = await agencyOf(params)
      const protocol = await protocolOf(agency, params)
      return await showProtocol(agency, protocol)
    },
  })

  ctx.commands.register({
    name: 'receipt.check',
    summary: "Check receipts against the protocol they claim to follow: first line, hashes, named steps. Structure only.",
    roles: ROLES,
    params: {
      agency: AGENCY,
      protocol: { type: 'string', positional: true, description: 'Protocol name; every protocol of the agency when absent.' },
      key: { type: 'string', positional: true, description: 'Receipt key (its file name without .md); every receipt when absent.' },
    },
    handler: async (params) => {
      const agency = await agencyOf(params)
      const named = params.protocol as string | undefined
      if (params.key !== undefined && named === undefined) throw new CommandError('invalid_params', 'a receipt key needs its protocol')
      const protocols = named === undefined ? (await listProtocols(agency)).map((p) => p.name) : [await protocolOf(agency, params)]
      const rows: unknown[][] = []
      for (const protocol of protocols) {
        for (const receipt of (await checkReceipts(agency, protocol, params.key as string | undefined)).receipts) {
          rows.push([protocol, receipt.key, receipt.outcome ?? '', receipt.ok ? 'ok' : 'fail', receipt.findings.map((f) => f.message).join('; ')])
        }
      }
      return { columns: ['protocol', 'receipt', 'outcome', 'check', 'findings'], rows } satisfies TableResult
    },
  })

  ctx.commands.register({
    name: 'proposal.ls',
    summary: "List an agency's proposals, as each protocol's PROPOSALS.md has them.",
    roles: ROLES,
    params: {
      agency: AGENCY,
      protocol: { type: 'string', positional: true, description: 'Protocol name; every protocol of the agency when absent.' },
    },
    handler: async (params) => {
      const agency = await agencyOf(params)
      const protocols = params.protocol === undefined ? (await listProtocols(agency)).map((p) => p.name) : [await protocolOf(agency, params)]
      const rows: unknown[][] = []
      for (const protocol of protocols) {
        for (const p of await readProposals(agency, protocol)) rows.push([protocol, p.id, p.title, p.state, p.dateRun, p.status])
      }
      return { columns: ['protocol', 'id', 'title', 'state', 'date, run', 'status'], rows } satisfies TableResult
    },
  })
}

export * from './read.ts'
