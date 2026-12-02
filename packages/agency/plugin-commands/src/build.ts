// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/README.md ("When pnpm 11 blocks dependency scripts": the failed installation reports the key pnpm suggests for a git-hosted package it refused to prepare under `pendingBuilds`, and the same installation with `approvedBuilds` allows it, pinned to its commit, the Web page's "Allow these scripts and retry") and src/index.ts (`installBundle`, `updateBundle` with `approvedBuilds`; a failed run restores `package.json` and `pnpm-lock.yaml`; `removeBundle`); packages/agency/repo-facts (`ownBuildKey`, `packageEntries`, `missingEntries`, `entryWords`); pnpm 11.28.5 as seen running it (`ERR_PNPM_PREPARE_PACKAGE` "Failed to prepare git-hosted package fetched from "<url>": <name>@<version> <pm>-install" for a build that fails; "has to be built but the build scripts were ignored" for one its `allowBuilds` key denies, which then installs unbuilt).
// Changed: no donor allows a build on a person's behalf. Here the retry DSH's page offers is made by agency when pnpm stopped for the plugin's own build at the commit being installed, since what allowed the install (the approval token of a third-party plugin, the index's listing) allows that build too; a key of any other package stays pending for the person, as in DSH. A package that would install and not start because nothing builds its entry files is refused before pnpm, and a build that fails or ends without them is said in words that name the plugin and the log.
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ChangeResult } from '@agency-agency/plugin-manager'
import { entryWords, missingEntries, ownBuildKey, packageEntries, printable, type PackageEntry } from '@agency-agency/repo-facts'
import type { Facts } from './facts.ts'

/** Where agency's repository says what an agency plugin must contain. */
export const PLUGIN_FORMAT = 'https://github.com/agency-agency/agency/blob/main/docs/store.md#what-a-plugin-repository-must-contain'

/** `name@version`, or what a package is known by. */
function named(facts: Pick<Facts, 'name' | 'version' | 'spec'>): string {
  return printable(facts.name === undefined ? facts.spec : `${facts.name}${facts.version === undefined ? '' : `@${facts.version}`}`)
}

/** The entries, said as the one entry or as entry points. */
function asEntry(entries: readonly PackageEntry[]): string {
  return entries.length === 1 ? `${entryWords(entries)} as its entry` : `${entryWords(entries)} as its entry points`
}

/**
 * The refusal of a Git package that would install and not start: an entry file is not in the repository at the commit, and it has
 * no `prepare` script to build it. Read before pnpm runs, so nothing is written.
 */
export function unbuiltRefusal(facts: Facts): Record<string, unknown> | undefined {
  const unbuilt = facts.unbuilt ?? []
  if (unbuilt.length === 0) return undefined
  const where = printable(`${facts.repository ?? facts.spec} at commit ${facts.commit ?? ''}`)
  const none = unbuilt.length === 1 ? 'which is not in the repository at that commit' : 'none of which is in the repository at that commit'
  return {
    code: 'invalid-spec',
    diagnostic: [
      `${named(facts)} from ${where} names ${printable(asEntry(unbuilt))}, ${none}, and it has no prepare script to build ${unbuilt.length === 1 ? 'it' : 'them'}, so it would install and not start. Nothing was written.`,
      `A plugin whose code is built declares a prepare script that makes those files; what an agency plugin must contain: ${PLUGIN_FORMAT}`,
    ].join('\n'),
  }
}

/** The change an install or update answered: an update's is the installation of its target. */
type Answer = ChangeResult | { readonly result: ChangeResult }
const changeOf = (answer: Answer): ChangeResult => 'result' in answer ? answer.result : answer

/**
 * Run an install or update; when pnpm stopped because the plugin's own build at the commit being installed waits for a decision
 * (`packageResult.kind` `build-blocked` and pnpm's key for it in `pendingBuilds`), run it once more allowing that key alone, as DSH's
 * "Allow these scripts and retry" does. What allowed the run allows the plugin's own build; any other key stays pending.
 * @param run - the call, given the keys to allow on the second run.
 * @param name - the package name the package.json at the commit declares.
 * @param spec - the Git spec the run pins.
 */
export async function allowingOwnBuild<T extends Answer>(run: (approved?: string[]) => Promise<T>, name: string | undefined, spec: string): Promise<T> {
  const first = await run()
  const change = changeOf(first)
  // A blocked run is `changed`: the plugin manager wrote the pending key to the profile's pnpm-workspace.yaml.
  if (name === undefined || change.application !== 'failed' || change.packageResult?.kind !== 'build-blocked') return first
  const key = ownBuildKey(change.pendingBuilds ?? [], name, spec)
  return key === undefined ? first : run([key])
}

/** Escape `text` for use in a regular expression. */
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What the log of a run is, in words. */
function logWords(change: ChangeResult): string {
  const path = change.packageResult?.logPath
  return path === undefined ? '' : ` The log of the build: ${printable(path)}`
}

/**
 * A change whose run failed because the plugin's own build failed (pnpm's `ERR_PNPM_PREPARE_PACKAGE` for that package), with words
 * that name the plugin, say its build failed and where the log is, before what pnpm printed. Any other change is left as it is.
 * @param change - an install's answer, or an update's target installation.
 * @param facts - what was read of the package at the commit.
 */
export function buildFailed(change: ChangeResult, facts: Pick<Facts, 'name' | 'version' | 'spec' | 'scripts'>): ChangeResult {
  const output = change.packageResult?.output ?? ''
  if (change.application !== 'failed' || facts.name === undefined || change.error === undefined) return change
  if (!new RegExp(`ERR_PNPM_PREPARE_PACKAGE\\][^\\n]*": ${literal(facts.name)}@`).test(output)) return change
  const script = facts.scripts?.prepare === undefined ? '' : ` (prepare: ${printable(facts.scripts.prepare)})`
  const words = `${named(facts)} was not installed: its build${script} failed.${logWords(change)}`
  return { ...change, error: { ...change.error, diagnostic: `${words}\n${change.error.diagnostic ?? ''}`.trimEnd() } }
}

/** Whether a regular file is at `path`. */
function isFile(path: string): boolean {
  try { return statSync(path).isFile() } catch { return false }
}

/**
 * The entries of the package installed under `dir` none of whose files it holds.
 * @param dir - the installed package's folder.
 * @returns the missing entries; none when its package.json cannot be read (the plugin manager has said so already).
 */
export function installedWithout(dir: string): PackageEntry[] {
  let manifest: unknown
  try { manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) } catch { return [] }
  return missingEntries(packageEntries(manifest), file => isFile(join(dir, file)))
}

/**
 * The answer of an install whose build ended without an entry file, after it was removed again: failed, with words that name the
 * plugin, what it lacks, why when pnpm says it did not run the build, and where the log is.
 * @param change - the install's answer.
 * @param facts - what was read of the package at the commit.
 * @param missing - the entries it lacks.
 * @param removal - the removal's answer, or why it could not be made.
 */
export function endedWithout(change: ChangeResult, facts: Pick<Facts, 'name' | 'version' | 'spec' | 'scripts'>, missing: readonly PackageEntry[], removal: ChangeResult | string): ChangeResult {
  const output = change.packageResult?.output ?? ''
  const script = facts.scripts?.prepare === undefined ? '' : ` (prepare: ${printable(facts.scripts.prepare)})`
  const ignored = /has to be built but the build scripts were ignored/.test(output)
    ? ' pnpm did not run its build: this profile\'s pnpm-workspace.yaml sets its allowBuilds key to false.'
    : ' What a package holds once built is what its package.json\'s "files" keeps.'
  // The removal took when it changed the profile without an error; rows that failed before it may still fail after it.
  const why = typeof removal === 'string' ? removal : removal.changed && removal.error === undefined ? undefined : removal.error?.diagnostic ?? removal.error?.code ?? 'nothing was removed'
  const left = why === undefined
    ? 'It was removed again: nothing of it is installed or selected.'
    : `It could not be removed again (${printable(why)}); \`agency remove_bundle ${printable(facts.name ?? '')}\` removes it.`
  const words = `${named(facts)} was not installed: its build${script} ended without ${printable(asEntry(missing))}.${ignored} ${left}${logWords(change)}`
  return {
    ...change, changed: why !== undefined, application: 'failed',
    error: { code: 'operation-error', diagnostic: words },
  }
}
