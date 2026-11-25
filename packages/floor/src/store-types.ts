/**
 * The floor's types the Store persists without owning them (`FloorTypes` in `@factory-floor/store`): settings and their
 * save origins and blocks, prompt versions, and the workflow Source's records. `policy.ts` imports this module, so every
 * program that reads settings through the floor sees the Store typed with them.
 */
import type { PromptVersion } from './app/prompts.ts'
import type { Settings, SettingsOrigin, SettingsSave } from './policy.ts'
import type { JournalLine, NestedPin, WorkflowRun } from './sources/workflow-store.ts'

declare module '@factory-floor/store' {
  interface FloorTypes {
    settings: Settings
    settingsOrigin: SettingsOrigin
    settingsSave: SettingsSave
    promptVersion: PromptVersion
    workflowRun: WorkflowRun
    journalLine: JournalLine
    nestedPin: NestedPin
  }
}
