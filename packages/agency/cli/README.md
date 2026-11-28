# @agency/cli

The generic, schema-driven client: it asks the running program's socket for `commands.schema`, builds a command line from the descriptors (flags, positionals, numbers, JSON values, repeats), calls or subscribes, and renders the answer.

## Use this package

- `runCli(argv, io)` runs one command: globals `--json`, `--socket`, `--profile`, `--help`, `--version`, then a dotted command found by the longest match (`agencies ls`). A worker's terminal says `hello` with its launch token first.
- `argvToParams`, `findCommand`, `render` and `UsageError` are the pieces; `runPluginNew` scaffolds a plugin package (`agency plugin new`).
- Exit codes follow `@agency/rpc`'s `EXIT_CODES`.

## Known Limitations and Deferred Work

- The floor's own verbs, with their hand-written help, live in `@factory-floor/cli`; a command found only by discovery has the help its descriptor gives.
- A table result renders as aligned text; there is no pager and no column choice.
