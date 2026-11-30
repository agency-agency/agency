# @agency-agency/rpc

Where a running agency core's Unix socket is, and how a core takes it.

- `controlSocketPath({ profile })`: `$AGENCY_CORE_SOCKET` when set, else `/tmp/agency-core-<uid>/<profile>.sock`, on Linux and macOS alike. The path must be shorter than `sun_path` (108 bytes on Linux, 104 on macOS).
- `listenOnSocket({ path, onConnection })`: the directory is ours with mode 0700 (refused otherwise), the socket is 0600, a socket that nothing answers on and that is ours with mode 0600 is replaced, anything else at the path is refused, a live core is refused, and two starts at once give one.

Donors are named in the first lines of `src/env.ts` and `src/server.ts`.
