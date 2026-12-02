// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/src/operations.ts (`viewProfilePackage`: the profile's pnpm run as `<command> <args...> view <spec> <fields...> --json` with the registry, in the profile directory, with the environment the profile's `packageManager` gives) and packages/boot/plugin-manager/tests (a stand-in package manager given as the profile's command).
// Changed: new. The stand-in answers `pnpm view` from a table handed to it in its environment, so a test of a registry install needs neither pnpm nor a registry; and `approved` runs a verb twice, the second time with the token the first answer gave, as a person runs the command it prints. `pluginFolder` is a plugin checkout on disk, since the verbs read a folder's package.json before the manager is called, and its entry file after.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { CommandCall } from '@agency-agency/commands'

/** The stand-in `pnpm view`: the answer listed for the spec after `view`, or pnpm's not-found on stderr and exit 1. */
const VIEW = `
const args = process.argv.slice(1)
const spec = args[args.indexOf('view') + 1]
const answers = JSON.parse(process.env.STAND_IN_VIEWS ?? '{}')
if (!Object.hasOwn(answers, spec)) { process.stderr.write('ERR_PNPM_FETCH_404 ' + spec + ' is not in the registry\\n'); process.exit(1) }
process.stdout.write(JSON.stringify(answers[spec]))
`

/**
 * A `profileContext` whose package manager is the stand-in `pnpm view`.
 * @param dir - the profile directory.
 * @param answers - a spec, as the verbs view it (`name@version`), to the manifest fields `pnpm view` prints for it.
 */
export function profileWithView(dir: string, answers: Record<string, unknown>) {
  return { dir, packageManager: { command: process.execPath, args: ['-e', VIEW], env: { STAND_IN_VIEWS: JSON.stringify(answers) } } }
}

/** A folder whose package.json declares agency.bundle, as a plugin checkout does, removed when the test ends: the verbs refuse any other path before the manager. */
export function pluginFolder(name = 'pkg'): string {
  const folder = mkdtempSync(join(tmpdir(), 'agency-plugin-folder-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, version: '1.0.0', agency: { bundle: { patch: './cordis.patch.yml' } } }))
  // Its entry, index.js, as Node takes it for a package that names neither main nor exports.
  writeFileSync(join(folder, 'index.js'), 'export function apply() {}\n')
  return folder
}

const call = (): CommandCall => ({ signal: AbortSignal.timeout(20000), notify: () => false })

/** What a first answer of a third-party install or update carries. */
export interface ApprovalAnswer {
  readonly code: string
  readonly diagnostic: string
  readonly approval: { readonly token: string; readonly command: string; readonly next: string[] } & Record<string, unknown>
}

/** The approval of an answer that is a `ChangeResult` or, for an update, a `PluginUpdateResult`. */
export function approvalIn(answer: unknown): ApprovalAnswer {
  const result = (answer as { result?: unknown }).result ?? answer
  return (result as { error: ApprovalAnswer }).error
}

/**
 * Run a verb whose first answer asks for approval, then run it again with the token, as the printed command does.
 * @returns the second answer, and the first one's approval.
 */
export async function approved(ctx: Context, verb: string, params: Record<string, unknown>): Promise<{ answer: unknown; first: ApprovalAnswer }> {
  const first = approvalIn(await ctx.commands.dispatch(verb, params, call()))
  expect(first.code).toBe('approval-required')
  const answer = await ctx.commands.dispatch(verb, { ...params, approve: first.approval.token }, call())
  return { answer, first }
}
