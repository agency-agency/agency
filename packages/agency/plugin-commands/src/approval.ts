// Donors: Orca src/cli/specs/plugin-install.ts:13-14 and skill-guides/orca-cli/references/plugins.md:158-180 ("fails with approval_required before anything is written; it lists ... the publisher and repository, and the exact command to re-run with --approve <fingerprint>"; a fingerprint that no longer matches is `approval_stale` "with the new grants and a new fingerprint"; the fingerprint is the first 32 hex characters of the SHA-256 of a JSON array that starts with a versioned literal, written `ap1-<hex>`; "The same data is in the JSON error.data ... so a program need not parse prose"; the message lines `Source: <repo> (<ref>) at commit <c>.` and `Publisher: <owner>.`); deepseek-ai/deepseek-harness@841f76d3 packages/client/ui-plugin-market/src/client/locales.ts:192 (`installTrust`, printed verbatim) and src/client/DiscoverSection.tsx `ConfirmDialog` (the facts shown before an install: title, version, author, source facts, the trust notice); packages/boot/plugin-manager/src/build-approval.ts (agency's own two steps for build scripts: `pendingBuilds`, then the same install with `approvedBuilds`, and `stale-approval` for a name no longer pending).
// Changed: the fingerprint binds the source (the repository, or the registry, or the tarball), the commit, the name and the version, which is what a person approves here; nothing is stored, so the same facts give the same token on any run. The error codes are the plugin manager's style: `approval-required`, and its own `stale-approval`. The publisher of a repository on a host other than GitHub is named with its host, since an owner's name proves nothing elsewhere. The ref a commit was read from follows the commit, and is not named for a commit given in full, so the stale answer to the printed command states the same facts in the same words as the first answer. Every text read from the package, the repository or the registry is shown through repo-facts' `printable`, in the lines and in the facts the answer carries, so none of it moves the cursor, hides or reorders text, or forges a line; the token is made from the facts as read. A token given that is not of the form agency gives (`ap1-` and 32 hexadecimal digits) keeps the code `stale-approval` and is said to be no approval agency gives, since it was mistyped, not made stale. A Git package with a `prepare` script gets one more line, saying that the approving command builds it with no further question. A registry package's token binds the integrity of its tarball where a Git package's binds the commit, so other bytes under the same name and version make a token stale; its answer names that integrity, and, when agency's index lists the same name and version with another one, says the index lists other bytes under them and names both; when the index lists a plugin of that name only from its repository, the answer names that repository and says this package is not it, since a stranger can publish any name outside agency's scope. When agency's index could not be read the first line says so, not that the index does not list it.
import { createHash } from 'node:crypto'
import { pinnedGitOrigin } from '@agency-agency/plugin-manager'
import { printable } from '@agency-agency/repo-facts'
import type { Facts } from './facts.ts'

/** DSH's `installTrust`, verbatim. */
export const INSTALL_TRUST = 'Plugins run on this machine with your permissions. Make sure you trust where this one comes from.'

/** For a Git package with a `prepare` script: what the one approving command also does (build.ts allows the plugin's own build with it). */
export const BUILD_WITH_APPROVAL = 'The command below also builds it at this commit: pnpm installs its devDependencies and runs its prepare script, with no second question for that build.'

/** What reading agency's index gave: its address, and why it could not be read when it could not. */
export interface IndexRead {
  readonly url: string
  readonly error?: string
  /** Registry: the integrity agency's index lists for the same name and version, when it lists one other than the registry gives. */
  readonly listedIntegrity?: string
  /** Registry: the repository of the plugin agency's index lists under the same name, when it lists no registry form of this package. */
  readonly listedFrom?: string
}

/**
 * The token a third-party install is approved with: the same facts always give the same token.
 * @param facts - what was read of the package.
 * @returns `ap1-` and 32 hex characters.
 */
export function approvalToken(facts: Facts): string {
  const source = facts.kind === 'git' ? pinnedGitOrigin(facts.spec) ?? facts.spec : facts.kind === 'registry' ? facts.registry ?? '' : facts.spec.trim()
  // What pins the content: a Git package's commit, a registry package's integrity.
  const pin = facts.kind === 'registry' ? facts.integrity ?? '' : facts.commit ?? ''
  const identity = ['agency-plugin-approval-v1', facts.kind, source, pin, facts.name ?? facts.file ?? '', facts.version ?? '']
  return `ap1-${createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32)}`
}

/** One word as a POSIX shell reads it back unchanged. */
export function shellWord(word: string): string {
  return /^[\w@%+=:,./#^-]+$/.test(word) && !word.startsWith('#') ? word : `'${word.replaceAll("'", `'\\''`)}'`
}

/** The approval an answer carries: the facts, the trust sentence, how agency's index was read, the token and the exact second command. */
export interface Approval extends Facts {
  readonly standing: 'third-party'
  readonly trust: string
  readonly index?: IndexRead
  readonly token: string
  /** The second command, as the words after `agency`. */
  readonly next: string[]
  /** The second command as one line to type. */
  readonly command: string
}

function listing(values: Readonly<Record<string, string>> | undefined): string {
  const entries = Object.entries(values ?? {})
  return entries.length === 0 ? 'none' : entries.map(([name, value]) => `${name} ${value}`).join(', ')
}

/** What the commit was read from, in words after it: a tag, a branch or the default branch; nothing for a commit given in full. */
function refWords(facts: Facts): string {
  if (facts.refKind === 'commit' || facts.refKind === undefined) return ''
  return ` (${facts.refKind === 'head' ? 'default branch' : facts.refKind} ${facts.ref ?? ''})`
}

/** The host after a publisher's name, for a repository on a host other than GitHub: anyone can own `agency-agency` there. */
function publisherHost(facts: Facts): string {
  const host = pinnedGitOrigin(facts.spec)?.split('/')[0]
  return host === undefined || host === 'github.com' ? '' : ` on ${host}`
}

/** The lines a person reads: what the package is, where it comes from, what it adds, the trust sentence and the command. */
function lines(facts: Facts, index: IndexRead | undefined, command: string): string[] {
  const named = facts.name === undefined ? facts.file ?? facts.spec : `${facts.name}${facts.version === undefined ? '' : `@${facts.version}`}`
  const where = facts.kind === 'git'
    ? `Source: ${facts.repository ?? facts.spec} at commit ${facts.commit ?? ''}${refWords(facts)}.`
    : facts.kind === 'registry' ? `Source: the registry ${facts.registry ?? 'that pnpm\'s configuration names'}.` : `Source: the tarball ${facts.spec.trim()}.`
  const rows = facts.rows ?? []
  const scripts = Object.entries(facts.scripts ?? {})
  return [
    ...facts.description === undefined ? [] : [`${named}: ${facts.description}`],
    where,
    ...facts.kind === 'registry' ? [facts.integrity === undefined ? 'Integrity: the registry gives none.' : `Integrity: ${facts.integrity}.`] : [],
    ...facts.publisher === undefined ? [] : [`Publisher: ${facts.publisher}${publisherHost(facts)}.`],
    ...facts.kind === 'registry' && facts.repository !== undefined ? [`Repository, as the package declares it: ${facts.repository}.`] : [],
    ...facts.license === undefined ? [] : [`License: ${facts.license}.`],
    facts.bundle === null ? 'Whether it declares agency.bundle is read when pnpm installs it.' : `Declares agency.bundle: ${facts.bundle ? 'yes' : 'no'}.`,
    ...facts.kind === 'git' ? [`Rows its patch adds: ${rows.length === 0 ? 'none' : rows.map(row => row.id === undefined ? row.name : `${row.id} (${row.name})`).join(', ')}.`] : [],
    ...(facts.overrides ?? []).length === 0 ? [] : [`Rows its patch changes: ${(facts.overrides ?? []).join(', ')}.`],
    ...(facts.unreadPatches ?? []).length === 0 ? [] : [`Patch files it names that are not files in the package at this commit, so their rows are not shown: ${(facts.unreadPatches ?? []).join(', ')}.`],
    ...facts.kind === 'tarball' ? [] : [`Engines: ${listing(facts.engines)}. Peers: ${listing(facts.peers)}.`],
    ...facts.kind === 'tarball' ? [] : [`Scripts pnpm could ask to run: ${scripts.length === 0 ? 'none' : scripts.map(([name, text]) => `${name}: ${text}`).join('; ')}.`],
    ...facts.kind === 'git' && facts.scripts?.prepare !== undefined ? [BUILD_WITH_APPROVAL] : [],
    ...index?.error === undefined ? [] : [`agency's index could not be read (${index.error}), so this is treated as third-party.`],
    ...index?.listedIntegrity === undefined ? [] : [`agency's index lists ${named} with the integrity ${index.listedIntegrity}; the registry gives ${facts.integrity ?? 'none'}.`],
    ...index?.listedFrom === undefined ? [] : [`agency's index lists a plugin named ${facts.name ?? named} from ${index.listedFrom}; this package is not it.`],
    INSTALL_TRUST,
    `To go ahead, run: ${command}`,
  ]
}

/**
 * The approval of a third-party install or update.
 * @param facts - what was read of the package.
 * @param index - how agency's index was read, for a Git or a registry package.
 * @param next - the second command without its `--approve`, as the words after `agency`.
 * @returns the approval, with the token and the full second command.
 */
export function approvalOf(facts: Facts, index: IndexRead | undefined, next: readonly string[]): Approval {
  const token = approvalToken(facts)
  const words = [...next, '--approve', token].map(printable)
  return {
    standing: 'third-party', ...shown(facts), trust: INSTALL_TRUST, ...index === undefined ? {} : { index: shown(index) }, token,
    next: words, command: ['agency', ...words].map(shellWord).join(' '),
  }
}

/** A value with every text in it, keys included, as `printable` writes it. */
export function shown<T>(value: T): T {
  if (typeof value === 'string') return printable(value) as T
  if (Array.isArray(value)) return value.map(shown) as T
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [printable(key), shown(item)])) as T
  return value
}

/** The form of a token `approvalToken` makes. */
const TOKEN = /^ap1-[0-9a-f]{32}$/u

/**
 * The error a third-party install or update answers with: `approval-required` when no token was given, `stale-approval`
 * when the token given does not match what was read now (a token of another form is said to be none agency gives). Its `approval` holds the facts and the new second command.
 */
export function approvalError(approval: Approval, given: string | undefined): { code: 'approval-required' | 'stale-approval'; diagnostic: string; approval: Approval } {
  const named = approval.name === undefined ? approval.file ?? approval.spec : `${approval.name}${approval.version === undefined ? '' : `@${approval.version}`}`
  const listed = approval.index?.error !== undefined ? 'could not be read'
    : approval.index?.listedIntegrity !== undefined ? 'lists other bytes under that name and version'
      : approval.index?.listedFrom !== undefined ? 'does not list this package' : 'does not list it'
  const head = given === undefined
    ? `${named} is third-party: agency's index ${listed}, so it is installed only once you approve it. Nothing was written.`
    : !TOKEN.test(given)
      ? `${printable(given)} is not an approval agency gives (ap1- and 32 hexadecimal digits); the one for ${named} is in the command below. Nothing was written.`
      : `The approval ${given} is stale: it is not the one for ${named} as it reads now. Nothing was written.`
  return {
    code: given === undefined ? 'approval-required' : 'stale-approval',
    diagnostic: [head, ...lines(approval, approval.index, approval.command)].join('\n'),
    approval,
  }
}
