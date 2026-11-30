// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/commands/src/index.ts. Changed: the role types are no longer exported.
export {
  COMMAND_NAME,
  CommandError,
  type CommandCall,
  type CommandDescriptor,
  type CommandErrorKind,
  type CommandSpec,
  type ParamSpec,
  type TableResult,
} from './types.ts'

export { default } from './registry.ts'
