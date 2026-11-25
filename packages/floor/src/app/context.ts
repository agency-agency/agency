// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/context.ts
// Changed: only the prompt builders; the Source skills, the CLI notes, the `textPage` re-export and the DSH transcript projection dropped.
/** Built-in prompt sections and role policies for the brain and its workers. */
import { promptFile } from './skill-files.ts'

/** Built-in host-delivery and tool-usage rules shared by both roles; a team may override them (`builtInParts`). */
export const sharedPrompt = promptFile('shared')
export const masterPrompt = promptFile('orchestrator')
export const workerPrompt = promptFile('worker')
/** Built-in policy sections referenced by role prompts; a team may override them. */
export const guides: Readonly<Record<string, string>> = Object.fromEntries(['subscriptions', 'replies', 'dispatch', 'work']
  .map(name => [name, promptFile(name)]))
/** Default text for the team-editable prompt sections (communication, ticket scope, and delivery). */
export const teamDefaults = {
  communication: promptFile('team/communication'), scope: promptFile('team/scope'), delivery: promptFile('team/delivery'),
}

export const mainAdmissionPolicy = promptFile('admission')

const handoff = { shared: promptFile('handoff'), orchestrator: promptFile('handoff-orchestrator'), worker: promptFile('handoff-worker') }
export const handoffPolicy = (role: 'orchestrator' | 'worker'): string => `${handoff.shared}\n${handoff[role]}`
