// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/context.ts
// Changed: only the prompt builders; the Source skills, the CLI notes, the `textPage` re-export and the DSH transcript projection dropped; only the worker's parts (no brain prompt, dispatch, admission or brain handoff).
/** Built-in prompt sections and the handoff policy of a worker. */
import { promptFile } from './skill-files.ts'

/** Built-in host-delivery and tool-usage rules every worker reads; a team may override them (`builtInParts`). */
export const sharedPrompt = promptFile('shared')
export const workerPrompt = promptFile('worker')
/** Built-in policy sections the worker prompt and the tool descriptions refer to; a team may override them. */
export const guides: Readonly<Record<string, string>> = Object.fromEntries(['subscriptions', 'replies', 'work']
  .map(name => [name, promptFile(name)]))
/** Default text for the team-editable prompt sections (communication, ticket scope, and delivery). */
export const teamDefaults = {
  communication: promptFile('team/communication'), scope: promptFile('team/scope'), delivery: promptFile('team/delivery'),
}

/** The handoff contract and a worker's part of it. */
export const handoffPolicy = `${promptFile('handoff')}\n${promptFile('handoff-worker')}`
