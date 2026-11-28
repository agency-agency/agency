# @factory-floor/service

What `factory-floor.service` runs, the example host config, and the specs that boot the whole floor.

- **The unit** is declared outside this repository (`nix/module.nix` renders one): a launcher with node 24 and herdr-core on
  `PATH` execs `<checkout>/bin/agency-service` with no arguments. It exports `FACTORY_FLOOR_{CHECKOUT,ENTRY,STATE_DIR,
  WORK_DIR,CONFIG_DIR,HOST,PORT}` and `HC_BIN`, sets `RestartPreventExitStatus=78`, and is not autostarted.
- **`bin/agency-service`** maps that environment onto the floor's names and execs `agency serve --profile floor`:

  | Unit | Floor | Row |
  |---|---|---|
  | `FACTORY_FLOOR_STATE_DIR` | `AGENCY_FLOOR_STATE_DIR` | `store.stateDir` |
  | `FACTORY_FLOOR_CONFIG_DIR` | `AGENCY_FLOOR_CONFIG=<dir>/floor.jsonc` | `orchestrator.configPath` |
  | `FACTORY_FLOOR_HOST`, `_PORT` | `AGENCY_FLOOR_WEB_HOST`, `_PORT` | `webserver.host`, `.port` |
  | `FACTORY_FLOOR_WORK_DIR` | `AGENCY_FLOOR_HOME` | where `profiles/floor` is created on first start |
  | node on `PATH` | `AGENCY_NODE` | the node workers' `agency report` and `agency mcp` run on |
  | the checkout | `AGENCY_BIN` | the command each worker's MCP config names |

  It exits 78 before booting when the config file is missing or no absolute node is found; the orchestrator exits 78
  when `floor.jsonc` does not parse. The hc core is the default socket (`$XDG_RUNTIME_DIR/herdr-core/default.sock`,
  the declared `hc-core.service`); the control socket is `$XDG_RUNTIME_DIR/agency-floor/floor.sock`.
- **`examples/floor.jsonc`**: every block of the host config, with the recipes `fake`, `shell`, `claude`, `codex` and
  `dsh`. Copy it to `~/.config/agency/factory-floor/floor.jsonc` and fix the paths marked HOST. No recipe uses
  `{sessionId}`: it needs a `floor/worker-launch` listener (P3's bundle-chat) to set one.
- **`examples/profile/`**: a profile layer over both bundles (the scheduled Source on, the panel on 3182);
  `bin/agency serve --profile packages/service/examples/profile --dump-config` shows what it composes.
- **Specs.** `test/examples.spec.ts` (unit): the examples parse and launch as written; `agency-service`'s refusals.
  `test/composition.rt.spec.ts` (`./check-runtime packages/service/`): the whole floor through `agency-service` on a
  private core, from `say` to a completed Ticket; `FLOOR_RT_TRANSCRIPT=<file>` keeps what each floor printed.
