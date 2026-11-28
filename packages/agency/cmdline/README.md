# @agency/cmdline

Command-line and process-lifecycle services for the launcher: the invocation's inner arguments (`cmdlineArgs`), the launcher's exit request (`appExit`) and readiness (`appReady`), provided with `provideCmdline`, and `parseCmdline` and `exitOnStdinEnd` for the plugins that read them.

## Use this package

- `parseCmdline` reads the arguments after the launcher's own flags with `node:util` `parseArgs`. It throws when the launcher did not provide `cmdlineArgs` and `appExit`, as DSH's does: a plugin that parses a command line without the launcher fails loudly, not with empty arguments.

## Known Limitations and Deferred Work

- It is a port of DSH's launch services onto `parseArgs`; the launcher that provides the two services is `@factory-floor/boot`.
