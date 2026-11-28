// The read side of an agency's protocols: `<agency>/.agency/protocols/<name>/` as the live protocols README fixes it
// (PLAYBOOK.md, steps/, receipts/<key>.md, PROPOSALS.md, <name>.workflow.js, versions/). Nothing here writes, runs a step
// or follows a symbolic link. There is no donor code: the shapes come from that README and from the owner's own folders.
import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** A protocol or receipt name that is one path segment: no separator, no `..`, no leading dot. */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function isSegment(value: string): boolean {
  return SEGMENT.test(value) && !value.includes('..')
}

export type Outcome = 'done' | 'partial' | 'stopped'

/** The README's rule 2: the first line is `done`, `partial` or `stopped: <why>`. A `partial: <why>` is read as partial too (the owner writes it). */
const FIRST_LINE = /^(done|partial|stopped)(?::\s.*)?$/

export function outcomeOf(firstLine: string): Outcome | undefined {
  const match = FIRST_LINE.exec(firstLine.trimEnd())
  return match ? (match[1] as Outcome) : undefined
}

export const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

function absent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function lstatOrUndefined(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error) {
    if (absent(error)) return undefined
    throw error
  }
}

/** The bytes of a regular file; undefined when it is absent, a symbolic link, a directory or anything else. */
async function readRegular(path: string): Promise<Buffer | undefined> {
  const st = await lstatOrUndefined(path)
  return st?.isFile() ? readFile(path) : undefined
}

/** Names in a directory whose entries are of one kind (a symbolic link is neither); an absent directory is empty. */
async function names(dir: string, kind: 'file' | 'directory'): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if (absent(error)) return []
    throw error
  })
  return entries
    .filter((e) => !e.name.startsWith('.') && (kind === 'file' ? e.isFile() : e.isDirectory()))
    .map((e) => e.name)
    .sort()
}

export interface AgencyDir {
  /** The agency's `.agency` directory, as discovery reports it. */
  dir: string
}

export const protocolsDir = (agency: AgencyDir): string => join(agency.dir, 'protocols')
export const protocolDir = (agency: AgencyDir, name: string): string => join(protocolsDir(agency), name)

// --- proposals --------------------------------------------------------------------------------------------------------

export type ProposalState = 'open' | 'accepted' | 'applied' | 'rejected' | 'unknown'

export interface Proposal {
  id: string
  title: string
  state: ProposalState
  /** The Status line as written. */
  status: string
  /** The Date, run line as written. */
  dateRun: string
}

/**
 * The entries of a PROPOSALS.md: each `## P<n>. <title>` heading and its `- Status:` and `- Date, run:` bullets. The entry
 * format shown in a fenced block at the top of the file is not an entry. A file in another shape yields no entries.
 * `applied` is read only from the word the Status line itself carries, never from the entry's presence.
 */
export function parseProposals(text: string): Proposal[] {
  const proposals: Proposal[] = []
  let current: Proposal | undefined
  let fenced = false
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const heading = /^##\s+(P\d+)\.\s*(.*)$/.exec(line)
    if (heading) {
      current = { id: heading[1]!, title: heading[2]!.trim(), state: 'unknown', status: '', dateRun: '' }
      proposals.push(current)
      continue
    }
    if (!current) continue
    const field = /^-\s+([^:]+):\s*(.*)$/.exec(line)
    if (!field) continue
    if (field[1] === 'Status') {
      current.status = field[2]!.trim()
      current.state = stateOf(current.status)
    } else if (field[1] === 'Date, run') current.dateRun = field[2]!.trim()
  }
  return proposals
}

function stateOf(status: string): ProposalState {
  const lower = status.toLowerCase()
  if (lower.startsWith('open')) return 'open'
  if (lower.startsWith('rejected')) return 'rejected'
  if (lower.startsWith('accepted')) return /;\s*applied\b/.test(lower) ? 'applied' : 'accepted'
  return 'unknown'
}

export async function readProposals(agency: AgencyDir, protocol: string): Promise<Proposal[]> {
  const bytes = await readRegular(join(protocolDir(agency, protocol), 'PROPOSALS.md'))
  return bytes ? parseProposals(bytes.toString('utf8')) : []
}

// --- protocols --------------------------------------------------------------------------------------------------------

export interface Protocol {
  name: string
  playbook: boolean
  steps: string[]
  workflows: string[]
  versions: string[]
  receipts: number
  /** The outcome word of the newest receipt (the last by name), or undefined with no receipt or an invalid first line. */
  latest?: { key: string; outcome?: Outcome }
  proposals: number
  openProposals: number
}

/** Every protocol directory of the agency, by name; an agency with no `.agency/protocols` has none. */
export async function listProtocols(agency: AgencyDir): Promise<Protocol[]> {
  const found = await names(protocolsDir(agency), 'directory')
  return Promise.all(found.map((name) => describeProtocol(agency, name)))
}

export async function describeProtocol(agency: AgencyDir, name: string): Promise<Protocol> {
  const dir = protocolDir(agency, name)
  const [playbook, steps, files, versions, receipts, proposals] = await Promise.all([
    readRegular(join(dir, 'PLAYBOOK.md')),
    names(join(dir, 'steps'), 'file'),
    names(dir, 'file'),
    names(join(dir, 'versions'), 'directory'),
    receiptKeys(agency, name),
    readProposals(agency, name),
  ])
  const newest = receipts.at(-1)
  const latest = newest === undefined ? undefined : { key: newest, outcome: outcomeOf(await firstLine(join(dir, 'receipts', `${newest}.md`))) }
  return {
    name,
    playbook: playbook !== undefined,
    steps,
    workflows: files.filter((f) => f.endsWith('.workflow.js')),
    versions,
    receipts: receipts.length,
    latest,
    proposals: proposals.length,
    openProposals: proposals.filter((p) => p.state === 'open').length,
  }
}

export interface Hashed {
  path: string
  sha256: string
}

export interface ProtocolDetail extends Protocol {
  /** The first line of PLAYBOOK.md that is a heading, without its marks. */
  title?: string
  playbookSha256?: string
  stepHashes: Hashed[]
  receiptKeys: string[]
}

export async function showProtocol(agency: AgencyDir, name: string): Promise<ProtocolDetail | undefined> {
  if (!isSegment(name) || !(await names(protocolsDir(agency), 'directory')).includes(name)) return undefined
  const dir = protocolDir(agency, name)
  const base = await describeProtocol(agency, name)
  const playbook = await readRegular(join(dir, 'PLAYBOOK.md'))
  const stepHashes: Hashed[] = []
  for (const step of base.steps) {
    const bytes = await readRegular(join(dir, 'steps', step))
    if (bytes) stepHashes.push({ path: `steps/${step}`, sha256: sha256(bytes) })
  }
  const title = playbook?.toString('utf8').split('\n').find((l) => /^#\s/.test(l))?.replace(/^#\s+/, '').trim()
  return {
    ...base,
    title,
    playbookSha256: playbook ? sha256(playbook) : undefined,
    stepHashes,
    receiptKeys: await receiptKeys(agency, name),
  }
}

// --- receipts ---------------------------------------------------------------------------------------------------------

/** A receipt is `receipts/<key>.md`; the key is the file name without its extension. Anything else in the folder is not one. */
export async function receiptKeys(agency: AgencyDir, protocol: string): Promise<string[]> {
  const files = await names(join(protocolDir(agency, protocol), 'receipts'), 'file')
  return files.filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3))
}

async function firstLine(path: string): Promise<string> {
  const bytes = await readRegular(path)
  return bytes ? (bytes.toString('utf8').split('\n', 1)[0] ?? '') : ''
}

export type FindingCode =
  | 'no_receipt'
  | 'bad_first_line'
  | 'playbook_hash_missing'
  | 'step_hash_missing'
  | 'hash_changed'
  | 'hash_target_missing'
  | 'hash_path_invalid'

export interface Finding {
  code: FindingCode
  /** The procedure file the finding is about, relative to the protocol directory, when it names one. */
  path?: string
  message: string
}

export interface ReceiptCheck {
  key: string
  outcome?: Outcome
  findings: Finding[]
  ok: boolean
}

/** `<sha256>  <path>` as `sha256sum` prints it; any words after the path are the writer's note. */
const HASH_LINE = /^([0-9a-f]{64})\s+(\S+)/

/**
 * Check one receipt against the protocol it claims to follow. Structural only: it never reads success into the prose.
 *  - the first line is `done`, `partial` or `stopped: <why>`;
 *  - every `<sha256>  <path>` line names a file of the protocol whose bytes still hash to it;
 *  - the PLAYBOOK.md hash is there when the protocol has a PLAYBOOK.md;
 *  - a step the receipt names as `steps/<name>` has a hash line.
 * A hash that differs now is shown, not excused: a later accepted proposal may have changed the file, and the reader
 * decides. An absent receipt is a finding too, never a pass.
 */
export async function checkReceipt(agency: AgencyDir, protocol: string, key: string): Promise<ReceiptCheck> {
  const dir = protocolDir(agency, protocol)
  const bytes = isSegment(key) ? await readRegular(join(dir, 'receipts', `${key}.md`)) : undefined
  if (!bytes) return { key, ok: false, findings: [{ code: 'no_receipt', message: `no receipt "${key}" for protocol "${protocol}"` }] }
  const lines = bytes.toString('utf8').split('\n')
  const findings: Finding[] = []
  const outcome = outcomeOf(lines[0] ?? '')
  if (!outcome) findings.push({ code: 'bad_first_line', message: 'first line is not "done", "partial" or "stopped: <why>"' })

  // A receipt may name a file by its absolute path; that is fine while it lies inside this protocol.
  const hashed = new Map<string, string>()
  for (const line of lines) {
    const match = HASH_LINE.exec(line)
    if (match) hashed.set(match[2]!.startsWith(`${dir}/`) ? match[2]!.slice(dir.length + 1) : match[2]!, match[1]!)
  }
  for (const [path, recorded] of hashed) {
    const parts = path.split('/')
    if (path.startsWith('/') || !parts.every(isSegment)) {
      findings.push({ code: 'hash_path_invalid', path, message: `${path}: not a path inside the protocol` })
      continue
    }
    const now = await readRegular(join(dir, ...parts))
    if (!now) findings.push({ code: 'hash_target_missing', path, message: `${path}: hashed in the receipt, no such file now` })
    else if (sha256(now) !== recorded) findings.push({ code: 'hash_changed', path, message: `${path}: differs from the hash in the receipt` })
  }

  if ((await readRegular(join(dir, 'PLAYBOOK.md'))) && !hashed.has('PLAYBOOK.md')) {
    findings.push({ code: 'playbook_hash_missing', path: 'PLAYBOOK.md', message: 'PLAYBOOK.md has no hash in the receipt' })
  }
  const steps = new Set(await names(join(dir, 'steps'), 'file'))
  const claimed = new Set<string>()
  for (const match of bytes.toString('utf8').matchAll(/\bsteps\/([A-Za-z0-9][A-Za-z0-9._-]*)/g)) if (steps.has(match[1]!)) claimed.add(match[1]!)
  for (const step of [...claimed].sort()) {
    if (!hashed.has(`steps/${step}`)) findings.push({ code: 'step_hash_missing', path: `steps/${step}`, message: `steps/${step}: named in the receipt, no hash for it` })
  }
  return { key, outcome, findings, ok: findings.length === 0 }
}

export interface ProtocolCheck {
  protocol: string
  receipts: ReceiptCheck[]
}

/** Check one receipt by key, or every receipt of the protocol; a protocol with none answers one `no_receipt` finding. */
export async function checkReceipts(agency: AgencyDir, protocol: string, key?: string): Promise<ProtocolCheck> {
  const keys = key === undefined ? await receiptKeys(agency, protocol) : [key]
  if (keys.length === 0) {
    return { protocol, receipts: [{ key: '', ok: false, findings: [{ code: 'no_receipt', message: `protocol "${protocol}" has no receipt` }] }] }
  }
  return { protocol, receipts: await Promise.all(keys.map((k) => checkReceipt(agency, protocol, k))) }
}
