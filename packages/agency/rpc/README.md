# @agency-agency/rpc

Donors: DSH's socket rules in `packages/experimental/cua-macos` and its `withFileLock` (`841f76d3`), and the prototype's `packages/agency/rpc` (nov-spike `0c1631b`, with its first `env.ts` at `15f5481`); each file names its own in its first lines.

Where a running agency core's Unix socket is, and how a core takes it.

- `controlSocketPath({ profile })`: `$AGENCY_CORE_SOCKET` when set; else `$XDG_RUNTIME_DIR/agency-core/<profile>.sock` when `XDG_RUNTIME_DIR` is set; else `/tmp/agency-core-<uid>/<profile>.sock` (macOS has no `XDG_RUNTIME_DIR`). The path must be shorter than `sun_path` (108 bytes on Linux, 104 on macOS).
- `listenOnSocket({ path, onConnection })`: the directory is ours with mode 0700 (refused otherwise), the socket is 0600, a socket that nothing answers on and that is ours with mode 0600 is replaced, anything else at the path is refused, a live core is refused, and two starts at once give one.
