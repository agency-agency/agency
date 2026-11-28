// `agency --help`, `agency <verb> --help`, and docs/cli.md, all from the verb table: the docs are the help, so they
// cannot drift (a spec compares docs/cli.md with `cliDocs()`; `scripts/with-node node --experimental-transform-types
// packages/cli/scripts/docs.ts` rewrites it).
import { PLUGIN_USAGE, SERVE_USAGE } from '@factory-floor/boot'
import { EXIT_CODES } from '@agency/rpc'
import { METHODS } from '@factory-floor/control'
import { COMMON, type OptionSpec, type Usage, type Verb } from './cli.ts'

/** The process verbs main.ts runs itself, before the table. */
export const PROCESS_LINES: readonly (readonly [string, string])[] = [
  [SERVE_USAGE.replace(/^usage: agency /, ''), 'Run the floor: the Cordis service with its profile\'s bundles.'],
  ['--dump-config --profile <name|dir> [--patch <file>]...', 'Print the composed entry rows as JSON, without starting.'],
  [PLUGIN_USAGE.replace(/^usage: agency /, ''), 'List or edit the profile\'s bundles; a serving floor recomposes on its own.'],
  ['mcp [--profile <name>] [--socket <path>]', 'The stdio MCP bridge a harness in a worker\'s terminal starts.'],
  ['--version', 'Print the version.'],
]

const line = (verb: Verb) => `agency ${verb.name}${verb.synopsis ? ` ${verb.synopsis}` : ''}`

function optionLines(options: Readonly<Record<string, OptionSpec>>): string[] {
  const entries = Object.entries(options).map(([name, spec]) => [`--${name}${spec.value ? ` ${spec.value}` : ''}`, spec.help] as const)
  const width = Math.max(...entries.map(([flag]) => flag.length))
  return entries.map(([flag, help]) => `  ${flag.padEnd(width)}  ${help}`)
}

function groups(verbs: readonly Verb[]): Map<string, Verb[]> {
  const grouped = new Map<string, Verb[]>()
  for (const verb of verbs) grouped.set(verb.group, [...grouped.get(verb.group) ?? [], verb])
  return grouped
}

/** The synopsis column of `agency --help`; a longer synopsis gets its summary on the next line. */
const SYNOPSIS_COLUMN = 48

function listed(synopsis: string, summary: string): string {
  if (synopsis.length <= SYNOPSIS_COLUMN) return `  ${synopsis.padEnd(SYNOPSIS_COLUMN)}  ${summary}`
  return `  ${synopsis}\n  ${' '.repeat(SYNOPSIS_COLUMN)}  ${summary}`
}

export function usage(verbs: readonly Verb[]): Usage {
  return {
    all: () => {
      const out = ['usage: agency <verb> [options]   (every verb also takes --json, --socket <path>, --profile <name>, --help)', '']
      for (const [group, members] of groups(verbs)) out.push(`${group}:`, ...members.map(verb => listed(line(verb), verb.summary)), '')
      out.push('process:', ...PROCESS_LINES.map(([synopsis, summary]) => listed(`agency ${synopsis}`, summary)), '')
      out.push('every command of the running program:', listed('agency commands ls', 'the command table with each command\'s roles; a command that is not a verb above runs as agency <name> [args], by what the table says of its parameters'), '')
      out.push(`exit codes: ${Object.entries(EXIT_CODES).map(([kind, code]) => `${kind} ${code}`).join(', ')}, anything else 1`)
      return out.join('\n')
    },
    verb: verb => [`usage: ${line(verb)}`, '', verb.summary, ...verb.notes ?? [], '', 'options:',
      ...optionLines({ ...verb.options, ...COMMON })].join('\n'),
  }
}

/**
 * `agency` with no arguments: where to begin, in ten lines. `guide` is the checkout's docs/getting-started.md, whose ten
 * steps scripts/demo runs. The web port is the floor's config, so the panel line names `agency status` for it.
 */
export function startHere(guide: string): string {
  return [
    'agency: the factory floor on herdr-core. Start here:',
    '  agency status                  is the floor up: hc, the Sources, workers, what needs you',
    '  agency say "<what you want>"   ask for work; a typed request is admitted by rule',
    '  agency view needs-me           what waits on you; agency view held is what the rules turned away, and why',
    '  agency ps                      the workers; agency attach <worker> --read-only watches one',
    '  agency ticket ls               the Tickets; agency ticket close <id> --reason <why> ends one',
    '  http://127.0.0.1:<port>/       the panel, once the profile lists bundle-web (port from agency status); /chat/ with bundle-chat',
    `  ${guide}`,
    '                                 ten steps, each with what it prints; scripts/demo runs them',
    '  agency --help                  every verb; the floor itself: systemctl --user status factory-floor',
  ].join('\n')
}

/** docs/cli.md. */
export function cliDocs(verbs: readonly Verb[]): string {
  const out = [
    '# agency CLI',
    '',
    '<!-- Generated from the verb table (packages/cli/src/verbs.ts) by packages/cli/scripts/docs.ts; edit the table, not this file. -->',
    '',
    'Every verb is one call on the floor\'s control socket (line-delimited JSON-RPC, plan P2 §2.7). The CLI never changes',
    'hc itself: only `attach` runs hc, and only to attach.',
    '',
    '- **Socket.** `--socket <path>`, else `$AGENCY_FLOOR_SOCKET`, else `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`',
    '  (`--profile`, default `floor`).',
    '- **Output.** Plain aligned text; `--json` prints the floor\'s answer as it came. An error is one line on stderr',
    '  (a JSON object with `--json`).',
    '- **Identity.** Inside a terminal the floor launched (`$AGENCY_FLOOR_TOKEN_FILE` set, with `$HC_TERMINAL_ID` or',
    '  `$AGENCY_WORKER`), every verb first says `hello` with that terminal and its launch token, and the floor decides the',
    '  role: a worker on its Ticket. Anywhere else the CLI is the floor\'s person (the socket is 0600 in a',
    '  0700 directory, the same trust as hc\'s own socket).',
    `- **Exit codes** (as hc): ${Object.entries(EXIT_CODES).map(([kind, code]) => `${kind} ${code}`).join(', ')}, anything else 1.`,
    '  A call that got no answer may have been carried out; the CLI says so and never repeats it.',
    '- **Not built yet.** `discover` and `handover` call methods that no handler answers yet (not_found, exit 3).',
    '- **One program, one socket.** The verbs below are rows of the same command table the core serves (`agency commands ls`',
    '  lists it for the role of the caller). A command that is not a verb here (`tree`, `agencies ls`, a plugin\'s own) runs',
    '  as `agency <name> [args]`: the client reads its parameters from `commands.schema` and prints a table or, with',
    '  `--json`, the answer. A streaming command (`events.watch`) prints its answer, then each notification as a JSON line,',
    '  until the program closes it (exit 5) or its reader goes away: stdin closed or stdout broken (exit 0).',
    '',
    '## Process verbs',
    '',
    ...PROCESS_LINES.map(([synopsis, summary]) => `- \`agency ${synopsis}\`: ${summary}`),
    '',
  ]
  out.push('## The command table', '',
    'The floor\'s rows on the core\'s table, with the roles that may call each (a worker reaches the floor on its own socket,',
    '`<profile>.worker.sock`, and only as a worker of one Ticket; `view`, `ps` and `events.watch` are not its to call).', '',
    '| Command | Roles | Summary |', '| --- | --- | --- |',
    ...Object.entries(METHODS).map(([method, spec]) => `| \`${method}\`${'stream' in spec ? ' (stream)' : ''} | ${spec.roles.join(', ')} | ${spec.summary.replaceAll('|', '\\|')} |`), '')
  for (const [group, members] of groups(verbs)) {
    out.push(`## ${group[0]!.toUpperCase()}${group.slice(1)}`, '')
    for (const verb of members) {
      out.push(`### \`agency ${verb.name}\``, '', '```', line(verb), '```', '', verb.summary, '')
      if (verb.method) out.push(`Control method: \`${verb.method}\`.`, '')
      for (const note of verb.notes ?? []) out.push(note, '')
      if (verb.options && Object.keys(verb.options).length) {
        out.push(...Object.entries(verb.options).map(([name, spec]) => `- \`--${name}${spec.value ? ` ${spec.value}` : ''}\`: ${spec.help}`), '')
      }
    }
  }
  return `${out.join('\n').trimEnd()}\n`
}
