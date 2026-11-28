// The read side of an agency's protocols: `<agency>/.agency/protocols/<name>/` as the live protocols README fixes it
// (PLAYBOOK.md, steps/, receipts/<key>.md, PROPOSALS.md, <name>.workflow.js, versions/). Nothing here writes, runs a step
// or follows a symbolic link. There is no donor code: the shapes come from that README and from the owner's own folders.
import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { type FileHandle, lstat, open, readdir } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

// --- files ------------------------------------------------------------------------------------------------------------

/** A name inside a protocol that a receipt may use: one path segment, no `..`, no leading dot. */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function isSegment(value: string): boolean {
  return SEGMENT.test(value) && !value.includes('..')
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

/** Whether `path` is a directory itself: a symbolic link to one is not. */
async function isDirectory(path: string): Promise<boolean> {
  return (await lstatOrUndefined(path))?.isDirectory() ?? false
}

/**
 * Uses the regular file at `parts` below `dir`, a directory already found; undefined when it is absent, is not a regular
 * file or is reached through a symbolic link. Each directory on the way is checked with lstat and the file is opened
 * O_NOFOLLOW, so no link is followed at any level; O_NONBLOCK keeps a FIFO from holding the open.
 */
async function withFileIn<T>(dir: string, parts: readonly string[], use: (file: FileHandle) => Promise<T>): Promise<T | undefined> {
  for (let depth = 1; depth < parts.length; depth++) {
    if (!(await isDirectory(join(dir, ...parts.slice(0, depth))))) return undefined
  }
  let file: FileHandle
  try {
    file = await open(join(dir, ...parts), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (absent(error) || (error as NodeJS.ErrnoException).code === 'ELOOP') return undefined
    throw error
  }
  try {
    return (await file.stat()).isFile() ? await use(file) : undefined
  } finally {
    await file.close()
  }
}

const readFileIn = (dir: string, ...parts: string[]): Promise<Buffer | undefined> => withFileIn(dir, parts, (file) => file.readFile())

/**
 * The sha256 of the file at `path` (by `/`) below `dir`, found as `withFileIn` finds it and read in chunks: a protocol folder
 * may hold files of a gigabyte. `signal` stops it between chunks, when the caller has gone.
 */
function hashFileIn(dir: string, path: string, signal?: AbortSignal): Promise<string | undefined> {
  return withFileIn(dir, path.split('/'), async (file) => {
    const hash = createHash('sha256')
    const chunk = Buffer.allocUnsafe(1 << 16)
    for (let read = 1; read > 0; ) {
      signal?.throwIfAborted()
      read = (await file.read(chunk, 0, chunk.length, null)).bytesRead
      hash.update(chunk.subarray(0, read))
    }
    return hash.digest('hex')
  })
}

/**
 * The names of the entries of one kind in `dir`, sorted, dot names left out. A symbolic link is of neither kind, and a
 * directory that is absent or is itself a link has no entries.
 */
async function names(dir: string, kind: 'file' | 'directory'): Promise<string[]> {
  if (!(await isDirectory(dir))) return []
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if (absent(error)) return []
    throw error
  })
  return entries
    .filter((e) => !e.name.startsWith('.') && (kind === 'file' ? e.isFile() : e.isDirectory()))
    .map((e) => e.name)
    .sort()
}

// --- protocols --------------------------------------------------------------------------------------------------------

export interface AgencyDir {
  /** The agency's `.agency` directory, as discovery reports it. */
  dir: string
}

/** One protocol of an agency, as `findProtocols` found it: a directory of `.agency/protocols`, never a link to one. */
export interface ProtocolDir {
  name: string
  dir: string
}

/** Every protocol of the agency, by name; an agency with no `.agency/protocols` has none. */
export async function findProtocols(agency: AgencyDir): Promise<ProtocolDir[]> {
  const root = join(agency.dir, 'protocols')
  return (await names(root, 'directory')).map((name) => ({ name, dir: join(root, name) }))
}

/** The protocol of the agency called `name`, or undefined when it has none of that name. */
export async function findProtocol(agency: AgencyDir, name: string): Promise<ProtocolDir | undefined> {
  return (await findProtocols(agency)).find((p) => p.name === name)
}

export type Outcome = 'done' | 'partial' | 'stopped'

/** The README's rule 2: the first line is `done`, `partial` or `stopped: <why>`. A `partial: <why>` is partial too (the owner writes it). */
const FIRST_LINE = /^(done|partial|stopped)(?::\s.*)?$/

export function outcomeOf(firstLine: string): Outcome | undefined {
  const match = FIRST_LINE.exec(firstLine.trimEnd())
  return match ? (match[1] as Outcome) : undefined
}

const firstLineOf = (bytes: Buffer | undefined): string => bytes?.toString('utf8').split('\n', 1)[0] ?? ''

export interface Protocol {
  name: string
  playbook: boolean
  steps: string[]
  workflows: string[]
  versions: string[]
  /** The receipt keys, by key. */
  receipts: string[]
  /** The receipt written last and its outcome word (none when its first line is not one); absent with no receipt. */
  latest?: { key: string; outcome?: Outcome }
  proposals: number
  openProposals: number
}

export async function describeProtocol(protocol: ProtocolDir): Promise<Protocol> {
  const [files, steps, versions, receipts, proposals] = await Promise.all([
    names(protocol.dir, 'file'),
    names(join(protocol.dir, 'steps'), 'file'),
    names(join(protocol.dir, 'versions'), 'directory'),
    receiptKeys(protocol),
    readProposals(protocol),
  ])
  const newest = await newestReceipt(protocol, receipts)
  const latest = newest === undefined ? undefined : await readFileIn(protocol.dir, 'receipts', `${newest}.md`)
  return {
    name: protocol.name,
    playbook: files.includes('PLAYBOOK.md'),
    steps,
    workflows: files.filter((f) => f.endsWith('.workflow.js')),
    versions,
    receipts,
    latest: newest === undefined ? undefined : { key: newest, outcome: outcomeOf(firstLineOf(latest)) },
    proposals: proposals.length,
    openProposals: proposals.filter((p) => p.state === 'open').length,
  }
}

/** Every protocol of the agency, described. */
export async function listProtocols(agency: AgencyDir): Promise<Protocol[]> {
  return Promise.all((await findProtocols(agency)).map(describeProtocol))
}

export interface Hashed {
  /** Relative to the protocol directory, as a receipt writes it. */
  path: string
  sha256: string
}

export interface ProtocolDetail extends Protocol {
  /** The first level-one heading of PLAYBOOK.md, without its mark. */
  title?: string
  /** The files a receipt hashes (PLAYBOOK.md, each workflow script, each step) with their hashes now. */
  hashes: Hashed[]
}

/** The protocol described, with the hashes a receipt would record now; `signal` stops the hashing when the caller has gone. */
export async function showProtocol(protocol: ProtocolDir, signal?: AbortSignal): Promise<ProtocolDetail> {
  const base = await describeProtocol(protocol)
  const playbook = base.playbook ? await readFileIn(protocol.dir, 'PLAYBOOK.md') : undefined
  const hashes: Hashed[] = playbook ? [{ path: 'PLAYBOOK.md', sha256: sha256(playbook) }] : []
  for (const path of [...base.workflows, ...base.steps.map((s) => `steps/${s}`)]) {
    const hash = await hashFileIn(protocol.dir, path, signal)
    if (hash) hashes.push({ path, sha256: hash })
  }
  const title = playbook?.toString('utf8').split('\n').find((l) => /^#\s/.test(l))?.replace(/^#\s+/, '').trim()
  return { ...base, title, hashes }
}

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

/** Any heading of the top two levels ends the entry before it. */
const HEADING = /^#{1,2}\s/
/** An entry's heading: `## P<n>. <title>` as the entry format writes it, or with a colon or a dash after the id. */
const PROPOSAL_HEADING = /^##\s+(P\d+)\b[\s.:–—-]*(.*)$/
const FIELD = /^-\s+([^:]+):\s*(.*)$/

/**
 * The entries of a PROPOSALS.md: each `## P<n>. <title>` heading and its `- Status:` and `- Date, run:` bullets. The entry
 * format shown in a fenced block at the top of the file is not an entry, and bullets under a heading that is not an entry
 * belong to none. A file in another shape yields no entries. `applied` is read only from the words the Status line itself
 * carries, never from the entry's presence.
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
    if (HEADING.test(line)) {
      const heading = PROPOSAL_HEADING.exec(line)
      current = heading ? { id: heading[1]!, title: heading[2]!.trim(), state: 'unknown', status: '', dateRun: '' } : undefined
      if (current) proposals.push(current)
      continue
    }
    if (!current) continue
    const field = FIELD.exec(line)
    if (!field) continue
    if (field[1] === 'Status') {
      current.status = field[2]!.trim()
      current.state = stateOf(current.status)
    } else if (field[1] === 'Date, run') current.dateRun = field[2]!.trim()
  }
  return proposals
}

/** The README's rule 4: `open`, `accepted <date> by <owner>`, then `; applied <date>`, or `rejected <date>`. */
function stateOf(status: string): ProposalState {
  const lower = status.toLowerCase()
  if (lower.startsWith('open')) return 'open'
  if (lower.startsWith('rejected')) return 'rejected'
  if (lower.startsWith('accepted')) return /(?:;|\band)\s*applied\b/.test(lower) ? 'applied' : 'accepted'
  return 'unknown'
}

export async function readProposals(protocol: ProtocolDir): Promise<Proposal[]> {
  const bytes = await readFileIn(protocol.dir, 'PROPOSALS.md')
  return bytes ? parseProposals(bytes.toString('utf8')) : []
}

// --- receipts ---------------------------------------------------------------------------------------------------------

/** A receipt is `receipts/<key>.md`; the key is the file name without its extension. Anything else in the folder is not one. */
export async function receiptKeys(protocol: ProtocolDir): Promise<string[]> {
  const files = await names(join(protocol.dir, 'receipts'), 'file')
  return files.filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3))
}

/**
 * The receipt written last: the latest modification time, the greater key on a tie. A run writes its one receipt, so this
 * is the newest run's; keys need not be dates, and in the owner's folders many are not.
 */
async function newestReceipt(protocol: ProtocolDir, keys: readonly string[]): Promise<string | undefined> {
  const times = await Promise.all(keys.map(async (key) => (await lstatOrUndefined(join(protocol.dir, 'receipts', `${key}.md`)))?.mtimeMs ?? -Infinity))
  let newest: number | undefined
  for (let i = 0; i < keys.length; i++) if (newest === undefined || times[i]! >= times[newest]!) newest = i
  return newest === undefined ? undefined : keys[newest]
}

export type FindingCode =
  | 'no_receipt'
  | 'bad_first_line'
  | 'playbook_hash_missing'
  | 'step_hash_missing'
  | 'hash_repeated'
  | 'hash_changed'
  | 'hash_target_missing'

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
  /** Paths the receipt hashes outside the protocol, as written. They are never read, so never checked, and fail nothing. */
  unchecked: string[]
  ok: boolean
}

/** `<sha256>  <path>` as `sha256sum` prints it, ` *<path>` in binary mode; any words after the path are the writer's note. */
const HASH_LINE = /^([0-9a-f]{64})\s+\*?(\S+)/

/** `written` relative to the protocol directory, by `/`, or undefined when it lies outside it. An absolute path inside is the same file. */
function insideProtocol(dir: string, written: string): string | undefined {
  const parts = relative(dir, resolve(dir, written)).split(sep)
  return parts.every(isSegment) ? parts.join('/') : undefined
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `text` names `steps/<step>`: a longer name that starts with it is not it, and a full stop after it ends a sentence. */
function namesStep(text: string, step: string): boolean {
  return new RegExp(`\\bsteps/${escapeRegExp(step)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])`).test(text)
}

/** What a receipt is checked against: whether the protocol has a PLAYBOOK.md, its steps, and a file's hash now, read once. */
interface Procedure {
  playbook: boolean
  steps: string[]
  hashNow(path: string): Promise<string | undefined>
}

async function procedureOf(protocol: ProtocolDir, signal?: AbortSignal): Promise<Procedure> {
  const [files, steps] = await Promise.all([names(protocol.dir, 'file'), names(join(protocol.dir, 'steps'), 'file')])
  const hashes = new Map<string, Promise<string | undefined>>()
  const hashNow = (path: string): Promise<string | undefined> => {
    if (!hashes.has(path)) hashes.set(path, hashFileIn(protocol.dir, path, signal))
    return hashes.get(path)!
  }
  return { playbook: files.includes('PLAYBOOK.md'), steps, hashNow }
}

const noReceipt = (key: string, message: string): ReceiptCheck => ({ key, findings: [{ code: 'no_receipt', message }], unchecked: [], ok: false })

/**
 * Check the receipt `key`, one the protocol has, against the protocol. Structural only: it never reads success into the prose.
 *  - the first line is `done`, `partial` or `stopped: <why>`;
 *  - every `<sha256>  <path>` line inside the protocol names a file whose bytes still hash to it, and one path has one hash;
 *  - the PLAYBOOK.md hash is there when the protocol has a PLAYBOOK.md;
 *  - a step the receipt names as `steps/<name>` has a hash line.
 * A hash that differs now is shown, not excused: a later accepted proposal may have changed the file, and the reader decides.
 */
async function check(protocol: ProtocolDir, procedure: Procedure, key: string): Promise<ReceiptCheck> {
  const bytes = await readFileIn(protocol.dir, 'receipts', `${key}.md`)
  if (!bytes) return noReceipt(key, `no receipt "${key}" for protocol "${protocol.name}"`)
  const text = bytes.toString('utf8')
  const lines = text.split('\n')
  const findings: Finding[] = []
  const outcome = outcomeOf(lines[0] ?? '')
  if (!outcome) findings.push({ code: 'bad_first_line', message: 'first line is not "done", "partial" or "stopped: <why>"' })

  const recorded = new Map<string, Set<string>>()
  const unchecked = new Set<string>()
  for (const line of lines) {
    const match = HASH_LINE.exec(line)
    if (!match) continue
    const path = insideProtocol(protocol.dir, match[2]!)
    if (path === undefined) unchecked.add(match[2]!)
    else recorded.set(path, (recorded.get(path) ?? new Set<string>()).add(match[1]!))
  }
  for (const [path, hashes] of recorded) {
    if (hashes.size > 1) findings.push({ code: 'hash_repeated', path, message: `${path}: hashed ${hashes.size} times in the receipt, with different values` })
    const now = await procedure.hashNow(path)
    if (now === undefined) findings.push({ code: 'hash_target_missing', path, message: `${path}: hashed in the receipt, no such file now` })
    else if (!hashes.has(now)) findings.push({ code: 'hash_changed', path, message: `${path}: differs from the hash in the receipt` })
  }

  if (procedure.playbook && !recorded.has('PLAYBOOK.md')) {
    findings.push({ code: 'playbook_hash_missing', path: 'PLAYBOOK.md', message: 'PLAYBOOK.md has no hash in the receipt' })
  }
  for (const step of procedure.steps) {
    const path = `steps/${step}`
    if (namesStep(text, step) && !recorded.has(path)) findings.push({ code: 'step_hash_missing', path, message: `${path}: named in the receipt, no hash for it` })
  }
  return { key, outcome, findings, unchecked: [...unchecked], ok: findings.length === 0 }
}

/**
 * Check the receipt `key` of the protocol. A key it has no receipt for is a `no_receipt` finding, never a pass. `signal`
 * stops the hashing when the caller has gone.
 */
export async function checkReceipt(protocol: ProtocolDir, key: string, signal?: AbortSignal): Promise<ReceiptCheck> {
  const [keys, procedure] = await Promise.all([receiptKeys(protocol), procedureOf(protocol, signal)])
  return keys.includes(key) ? check(protocol, procedure, key) : noReceipt(key, `no receipt "${key}" for protocol "${protocol.name}"`)
}

/**
 * Check every receipt of the protocol, by key, one after another: each file is hashed once for all of them, and `signal`
 * stops the work when the caller has gone. A protocol with none answers one `no_receipt` finding.
 */
export async function checkReceipts(protocol: ProtocolDir, signal?: AbortSignal): Promise<ReceiptCheck[]> {
  const [keys, procedure] = await Promise.all([receiptKeys(protocol), procedureOf(protocol, signal)])
  if (keys.length === 0) return [noReceipt('', `protocol "${protocol.name}" has no receipt`)]
  const checks: ReceiptCheck[] = []
  for (const key of keys) {
    signal?.throwIfAborted()
    checks.push(await check(protocol, procedure, key))
  }
  return checks
}
