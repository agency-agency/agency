# @factory-floor/mcp

`agency mcp` is the stdio MCP server a harness in a worker's terminal starts as `orchestrator`. It carries the
harness's tool calls to the floor's control socket. The floor, not the caller, decides which tools a terminal holds and
which Ticket they act on.

## What the bridge reads

| Variable | Use |
|---|---|
| `AGENCY_FLOOR_SOCKET` | the control socket when `--socket` names none; without either, `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock` (`--profile`, default `floor`) |
| `HC_TERMINAL_ID` | sent as `hello.terminal`; when a harness does not pass it on, `AGENCY_WORKER` (the worker name) is sent instead |
| `AGENCY_FLOOR_TOKEN_FILE` | the launch token, read with `O_NOFOLLOW` and sent as `hello.token` |
| `AGENCY_FLOOR_LAUNCH_FILE` | the same file, read when `AGENCY_FLOOR_TOKEN_FILE` is unset (a harness that scrubs credential-shaped names drops that one) |
| `AGENCY_NODE` | read by `bin/agency`: the node to run, so that the bridge starts without a nix shell |
| `AGENCY_MCP_LOG` | optional: a file (0600) the bridge also appends its link lines to (`connected to <socket> as <role>: <n> tools`, `floor down: …`). A harness keeps a stdio server's stderr: Claude Code 2.1.331 shows none of it in its MCP log or `--debug-file` |

## Control methods it calls

The answers are those of `FloorTools.list` and `FloorTools.call` in `packages/floor/src/app/tools/host.ts`. The control
handlers pass them through with the connection's identity and signal.

| Method | Params | Result |
|---|---|---|
| `hello` | `{terminal?, token?}` | the identity record, which `whoami` shows |
| `tools.list` | none | `{tools: [{name, description, inputSchema}], none?}`; `none` says why the list is empty |
| `tools.call` | `{name, arguments}` | `{content: [{type: 'text', text}], isError?}`; a refusal is a result, not an error |

The worker tools take no Ticket id. The floor binds them to the caller's own Ticket, and only while the caller's
Assignment is still that Ticket's current one.

## How the bridge behaves

| Case | Harness sees |
|---|---|
| `hello` refused (unknown terminal, wrong token) | only `whoami`, which returns the refusal. The refused hello is retried 4 times, because the binding can be written just after the harness starts. |
| A known caller with no tools (a person, a replaced Assignment) | only `whoami`, which returns the identity and `none` |
| The floor is not up | `whoami` until it answers, then `notifications/tools/list_changed` |
| The floor restarts | the last tool list. Calls fail with "Nothing was sent" until it reconnects (backoff 1 s to 30 s). |
| The harness closes stdin or signals the bridge | calls the floor is still answering finish first (at most `closeWaitMs`, default 10 s); a call that arrives while the bridge closes is refused as unsent |
| A call that gets no answer (timeout 120 s, or the connection closes) | `isError`, saying it may have been carried out. It is never repeated. |

`orchestrator_read`, `orchestrator_workflow_status`, `orchestrator_workflow_trace` and `whoami` carry `readOnlyHint`; the server's `instructions` say what the tools are for and that an unanswered call may have run.

## Known limitations

- The read-only names (`READ_ONLY_TOOLS`) are kept in the bridge, since the floor's `tools.list` carries no annotations. `packages/floor/test/mcp-bridge.spec.ts` fails when the floor stops defining one of them; a new read-only floor tool has to be added to the set by hand.
- The floor's tools have no other annotations, so a harness takes every other tool as possibly destructive (the MCP default).

## Configuration for `{mcpConfig}`

`writeMcpConfig(stateDir, id, {command?, env?})` lives in `@factory-floor/mcp/config`, which loads no MCP code. It
writes `<stateDir>/mcp/<id>.json`, mode 0600 in a 0700 directory:

```json
{"mcpServers": {"orchestrator": {"command": "<abs agency>", "args": ["mcp"], "env": {"AGENCY_NODE": "<floor's node>"}}}}
```

- `command` defaults to `$AGENCY_BIN`, else this checkout's `bin/agency`.
- Pass the worker's `workerEnv(...)` as `env` for a harness that does not hand its own environment to MCP servers.
- A relaunch under the same id replaces the file in one rename.
- `removeMcpConfig(stateDir, id)` deletes it.
