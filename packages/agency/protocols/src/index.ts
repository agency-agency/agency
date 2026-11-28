// The read side of an agency's protocols as four commands: protocol.ls, protocol.show, protocol.proposals and receipt.check.
// Each is scoped to one agency by its id, as `agencies.show` is, and answers from files: nothing is written, run or filed.
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@agency/agencies/service'
import { CommandError, type ParamSpec, type TableResult } from '@agency/commands'
import {
  checkReceipt,
  checkReceipts,
  findProtocol,
  findProtocols,
  listProtocols,
  readProposals,
  showProtocol,
  type AgencyDir,
  type ProtocolDir,
  type ReceiptCheck,
} from './read.ts'

export const name = 'protocols'
export const inject = ['agencies', 'commands'] as const

/** The person, whose home the agencies are: the same gate as `agencies.ls`. */
const ROLES = ['person']

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

const AGENCY: ParamSpec = { type: 'string', required: true, positional: true, description: 'Agency id (see `agency agencies ls`).' }
const PROTOCOL: ParamSpec = { type: 'string', required: true, positional: true, description: 'Protocol name (see `agency protocol ls`).' }
const ANY_PROTOCOL: ParamSpec = { type: 'string', positional: true, description: 'Protocol name; every protocol of the agency when absent.' }

/** The findings of one check as one cell, with the hashes it did not check last. */
function findingsText(receipt: ReceiptCheck): string {
  const text = receipt.findings.map((f) => f.message)
  if (receipt.unchecked.length > 0) text.push(`not checked, outside the protocol: ${receipt.unchecked.join(', ')}`)
  return text.join('; ')
}

export function apply(ctx: Context): void {
  /** Runs `read` on the agency `params.agency` names. A folder this program may not read answers `unavailable`, as in `agencies.show`. */
  async function inAgency<T>(params: Record<string, unknown>, read: (agency: AgencyDir) => Promise<T>): Promise<T> {
    const id = params.agency as string
    const agency = await ctx.agencies.get(id)
    if (!agency) throw new CommandError('not_found', `agency "${id}" not found`)
    try {
      return await read(agency)
    } catch (error) {
      if (error instanceof CommandError || typeof (error as NodeJS.ErrnoException | null)?.syscall !== 'string') throw error
      throw new CommandError('unavailable', `agency "${id}": ${(error as Error).message}`, { cause: error })
    }
  }

  async function protocolOf(agency: AgencyDir, params: Record<string, unknown>): Promise<ProtocolDir> {
    const protocol = await findProtocol(agency, params.protocol as string)
    if (!protocol) throw new CommandError('not_found', `no protocol "${params.protocol as string}" in agency "${params.agency as string}"`)
    return protocol
  }

  /** The protocol `params.protocol` names, or every protocol of the agency when it names none. */
  async function protocolsOf(agency: AgencyDir, params: Record<string, unknown>): Promise<ProtocolDir[]> {
    return params.protocol === undefined ? findProtocols(agency) : [await protocolOf(agency, params)]
  }

  ctx.commands.register({
    name: 'protocol.ls',
    summary: "List an agency's protocols and the outcome of each one's newest receipt.",
    roles: ROLES,
    params: { agency: AGENCY },
    handler: (params) =>
      inAgency(params, async (agency): Promise<TableResult> => ({
        columns: ['protocol', 'playbook', 'steps', 'workflows', 'receipts', 'latest', 'proposals', 'open'],
        rows: (await listProtocols(agency)).map((p) => [
          p.name,
          p.playbook,
          p.steps.length,
          p.workflows.length,
          p.receipts.length,
          p.latest ? `${p.latest.key}: ${p.latest.outcome ?? 'invalid first line'}` : '',
          p.proposals,
          p.openProposals,
        ]),
      })),
  })

  ctx.commands.register({
    name: 'protocol.show',
    summary: 'Show one protocol: its PLAYBOOK, workflows and steps with their hashes now, its versions and its receipts.',
    roles: ROLES,
    params: { agency: AGENCY, protocol: PROTOCOL },
    handler: (params, call) => inAgency(params, async (agency) => showProtocol(await protocolOf(agency, params), call.signal)),
  })

  ctx.commands.register({
    name: 'protocol.proposals',
    summary: "List an agency's proposals as each protocol's PROPOSALS.md has them, with the state its Status line gives.",
    roles: ROLES,
    params: { agency: AGENCY, protocol: ANY_PROTOCOL },
    handler: (params) =>
      inAgency(params, async (agency): Promise<TableResult> => {
        const rows: unknown[][] = []
        for (const protocol of await protocolsOf(agency, params)) {
          for (const p of await readProposals(protocol)) rows.push([protocol.name, p.id, p.title, p.state, p.dateRun, p.status])
        }
        return { columns: ['protocol', 'id', 'title', 'state', 'date, run', 'status'], rows }
      }),
  })

  ctx.commands.register({
    name: 'receipt.check',
    summary: 'Check receipts against the protocol they claim to follow: first line, hashes, named steps. Structure only.',
    roles: ROLES,
    params: {
      agency: AGENCY,
      protocol: ANY_PROTOCOL,
      key: { type: 'string', positional: true, description: 'Receipt key (its file name without .md); every receipt when absent.' },
    },
    handler: (params, call) => {
      if (params.key !== undefined && params.protocol === undefined) throw new CommandError('invalid_params', 'a receipt key needs its protocol')
      return inAgency(params, async (agency): Promise<TableResult> => {
        const rows: unknown[][] = []
        for (const protocol of await protocolsOf(agency, params)) {
          const checks = params.key === undefined
            ? await checkReceipts(protocol, call.signal)
            : [await checkReceipt(protocol, params.key as string, call.signal)]
          for (const r of checks) rows.push([protocol.name, r.key, r.outcome ?? '', r.ok ? 'ok' : 'fail', findingsText(r)])
        }
        return { columns: ['protocol', 'receipt', 'outcome', 'check', 'findings'], rows }
      })
    },
  })
}

export * from './read.ts'
