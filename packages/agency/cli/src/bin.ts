// Donor: agency-agency/agency@0c1631b (nov-spike) packages/cli/src/main.ts (a bin file that hands process.argv to the CLI and sets the exit code); deepseek-ai/deepseek-harness@841f76d3 apps/cli/src/bin.ts (`process.exitCode`).
// Changed: only the client; it never starts a core. The launcher's own `agency <verb>` reaches the same function through `runClient`.
import { runClient } from './run.ts'

process.exitCode = await runClient(process.argv.slice(2))
