# Lineage

Every file or concept factory-floor takes from another project has one row here. A lifted or ported file also
starts with a one-line header naming its donor, pin, licence and original path (format in `docs/conventions.md`),
plus one line saying how it changed when it did. `scripts/lineage-check` (part of `./check`) enforces both ways:
a header without a row fails, a file row without its file or header fails, and every donor pin must be listed below.

## Pins

| Donor | Pin | Licence | Copyright | Use |
|---|---|---|---|---|
| `mecattaf/dsh-superagent-prototype` | `27e244b` | MIT | 2026 DeepSeek Harness Team | domain: core, store, floor, workflow (tag `floor-v2.7`) |
| `agency-agency/substrate` | `6e6a722` | own | same owner as this repository | the ultracode interpreter, CONWIP |
| `agency-agency/communications` | `6d6c0a9` | Apache-2.0 | same owner as this repository | the Nix package shape (F30) |
| `mecattaf/dotfiles` | `15b1b4d6` | own | same owner as this repository | factory-floor.service and its launcher (D13), as the Home Manager module (F30) |
| `devswha/ovis` | `741a7f1d` | MIT | 2026 devswha | hc client, core model, approvals, alert policy, cards |
| `deepseek-ai/deepseek-harness` | `4b399c3` | MIT | 2026 DeepSeek | boot, webserver, frontend-static |
| `Norman-else/dsh-claude` | `e78e581` | MIT | 2026 dsh-claude contributors | route discipline (`src/http.ts`) |
| `herdrdev/herdr-core` | `v0.1.22` | Apache-2.0 | herdr-core authors | the hc OpenRPC schema and its conformance tests |
| `herdrdev/herdr-app` | `3e6d564` | Apache-2.0 | herdr-app authors | the hc event reducer only |
| `mvschwarz/openrig` | `0c9c28241` | Apache-2.0 | 2026 Mike Schwarz | concepts only, no code |
| `agency-agency/imagine` | `4ad7578` | MIT | 2026 Connor Prussin | the session catalogue's relay frame protocol (`relay --watch`), concept only |

## Files and concepts

Modes: `verbatim` (byte for byte apart from the header), `near-verbatim` (mechanical edits: imports, names),
`port` (rewritten from the donor), `concept` (an idea re-expressed, no code), `pending` (planned, owner WP in Note),
`dropped` (a donor file deliberately not taken). A `Floor path` ending in `/**` covers every file below it.

| Floor path | Donor | Pin | Donor path | Mode | Note |
|---|---|---|---|---|---|
| `packages/boot/src/manifest.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/util/package-manifest/src/types.ts` | port | bundle and profile halves only, key `agency`, `bundle.required` added (F4) |
| `packages/boot/src/profile.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/boot/app-boot/src/profile.ts` | port | loadProfile, layer composition, root template, path-name anchoring; no runtime resolution, compatibility gate or home layer (F4) |
| `packages/boot/src/audit.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/boot/app-boot/src/index.ts` | port | inactiveEntries, auditStartupEntries, diagnostics; required ids from bundles, absent id fatal (F4) |
| `packages/boot/src/fail-loud.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/boot/app-boot/src/index.ts` | near-verbatim | installFailLoud, FAIL_LOUD_RELEASE_TIMEOUT_MS (F4) |
| `packages/boot/src/shutdown.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `apps/cli/src/process-shutdown.ts` | near-verbatim | createProcessShutdown (F4) |
| `packages/boot/src/serve.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `apps/cli/src/profile-boot.ts` | port | runProfile with boot() and mountRootInclude() inlined; SIGHUP recompose and hmr heal from the cordis-node24 spike (F4) |
| `packages/boot/README.md` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/boot/app-boot/README.md` | port | profile layout and the startup failure matrix, restated (F4) |
| `nix/package.nix` | `agency-agency/communications` | `6d6c0a9` | `nix/package.nix` | port | fetchPnpmDeps (fetcherVersion 4) and the pnpm 11 env; a workspace tree run from source instead of `pnpm deploy` and bundles (F30) |
| `nix/module.nix` | `mecattaf/dotfiles` | `15b1b4d6` | `home/factory-floor.nix` | port | the same unit and launcher text (same store path in checkout mode); store mode by default, overlay, require, bundles (F30) |
| `packages/boot/src/watch-config.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/boot/hmr/src/watch-config.ts` | port | exact-path chokidar watch with serial refresh, no Context or logger; the profile-inputs fingerprint from hmr `index.ts` lastInputs (F32) |
| `packages/boot/src/plugin.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `apps/cli/src/plugin.ts` | port | `agency plugin`: the bundle-list edit of plugin-manager `operations.ts` reconcile() and anchorPathSpec(); no exemptions, run records or rollback; pnpm only in a profile that owns its node_modules (F32) |
| `packages/chat/model/src/protocol.ts` | `devswha/ovis` | `741a7f1d` | `shared/protocol.ts` | near-verbatim | C0: the conversation card types only; task_result and goal_wait dropped, `source` widened |
| `packages/workflow/src/backend.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/backend.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/backend.ts` as vendored there + F2: `AgentOpts.recipe` with `pair` as alias, `routeRecipe()`, the attempt doc line (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/cli.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/cli.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/cli.ts` as vendored there |
| `packages/workflow/src/index.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/index.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/index.ts` as vendored there |
| `packages/workflow/src/interpreter.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/interpreter.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/interpreter.ts` as vendored there + F2: no `tokens` when unmeasured, `resumed` line on resume, the `maxAttempts` doc line; N1 local patch: one agentId per call; no default concurrency (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/journal.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/journal.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/journal.ts` as vendored there + F2: the `resumed` line type (decoded, a run boundary in `splitRuns`); lines checked by hand, not by Effect Schema (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/jsonschema.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/jsonschema.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/jsonschema.ts` as vendored there + F2: the validator cache is an LRU (`LruMap`, `VALIDATOR_CACHE_CAP`) (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/key.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/key.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/key.ts` as vendored there + F2: `recipe` in `ROUTE_OPTS` (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/meta.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/meta.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/meta.ts` as vendored there; the meta shape checked by hand, not by Effect Schema (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/replay.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/replay.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/replay.ts` as vendored there |
| `packages/workflow/src/sandbox.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/sandbox.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/sandbox.ts` as vendored there |
| `packages/workflow/test/edges.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/edges.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/fidelity.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/fidelity.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/helpers.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/helpers.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/meta.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/meta.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/reverify-2026-09-24.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/reverify-2026-09-24.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/semantics.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/semantics.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/`; a fully cached resume journals one `resumed` line; the default-concurrency case is a run with no bound |
| `packages/workflow/test/sessions.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/sessions.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/successor-r1.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/successor-r1.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/successor-r2.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/successor-r2.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/successor-r3.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/successor-r3.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/successor-r5.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/successor-r5.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/fixtures/fixture-3.workflow.js` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/fixture-3.workflow.js` | verbatim | the three-node fixture script |
| `packages/workflow/test/zero-dispatch.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-zero-dispatch.spec.ts` | port | first case on a scripted backend instead of the workflow Source (the Source-level case is F10's) |
| `packages/workflow/VENDORED.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/README.md` | port | provenance rewritten (fork delta, F2 changes); the contract summary kept |
| `packages/hc/src/port.ts` | `herdrdev/herdr-core` | `v0.1.22` | `schema/hc.openrpc.json` | concept | HcPort types written from the Terminal, Status, FirstMessage, WaitResult, SendResult and event shapes, with the S4 §7.1 method set; F11 aligns them with the generated types |
| `packages/hc/src/fake.ts` | `herdrdev/herdr-core` | `v0.1.22` | `crates/herdr-core/src/status.rs` | concept | FakeHc keeps the measured hc rules: turn counting on leaving `working`, status reset on exit, blocked before `if` in send |
| `packages/hc-client/schema/hc.openrpc.json` | `herdrdev/herdr-core` | `v0.1.22` | `schema/hc.openrpc.json` | verbatim | sha256 `e4f018b6…abeeb4`; equals `rpc.discover` of the fleet 0.1.22 binary (`live.rt.spec.ts`) |
| `packages/hc-client/src/hc-api.generated.ts` | `herdrdev/herdr-core` | `v0.1.22` | `schema/hc.openrpc.json` | port | generated by `scripts/gen-types.ts`, all 36 methods with per-method error kinds |
| `packages/hc-client/scripts/gen-types.ts` | `devswha/ovis` | `741a7f1d` | `scripts/hc-types.ts` | port | node script, every schema method, error-kind unions, `--check` |
| `packages/hc-client/src/connection.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/connection.ts` | near-verbatim | + per-method timeouts, `$/cancelRequest`, 1 MiB event bonus credit, `uncertain`, transport `failure()` |
| `packages/hc-client/src/errors.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/connection.ts` | port | `HcError`/`HcReplyError` moved out, with `uncertain`, `hint`, `code` |
| `packages/hc-client/src/transport-socket.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/socket-transport.ts` | port | `node:net`, synchronous; the default transport; never starts a core |
| `packages/hc-client/src/transport-spawn.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/hc-connect.ts` | port | `child_process.spawn`; `AGENCY_*`/`FLOOR_*` env filter; live-core refusal |
| `packages/hc-client/src/endpoint.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-socket.ts` | port | own TOML `socket` read, realpath compare, holder path, 107-byte check |
| `packages/hc-client/src/line-reader.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr/line-reader.ts` | near-verbatim | `Buffer.concat` → a Uint8Array join |
| `packages/hc-client/src/events.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/event-stream.ts` | near-verbatim | `HcEvent` defined here; params and credit mode |
| `packages/hc-client/src/event-lines.ts` | `herdrdev/herdr-app` | `3e6d564` | `src/hc.rs` | port | `EventLines` reducer, Rust → TS; `live_for` left out |
| `packages/hc-client/src/compat.ts` | `herdrdev/herdr-app` | `3e6d564` | `src/hc.rs` | port | `check(hello)`/`USES` with the floor's method set, min 0.1.22 |
| `packages/hc-client/src/core-model.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-model.ts` | port | trimmed: no layout doc, no OpenCode session, no Letta title. K2: the one model of a core's terminals (CoreTerminal facts, seq, label filter, reseed, held second rest report, sticky app, a prompt's turn is not a finished one); chat-status's StatusModel is a view over it |
| `packages/hc-client/src/status.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/snapshot.ts` | port | the pure status helpers only |
| `packages/hc-client/src/keys.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/snapshot.ts` | near-verbatim | the key helpers only |
| `packages/hc-client/src/attention.ts` | `devswha/ovis` | `741a7f1d` | `shared/attention.ts` | port | status words, roll-up, `herdr.seen`, `nestRows` |
| `packages/hc-client/src/agent-identity.ts` | `devswha/ovis` | `741a7f1d` | `server/agent-identity.ts` | port | Linux only, a short binary table instead of the agent catalog |
| `packages/hc-client/src/foreground-job.ts` | `devswha/ovis` | `741a7f1d` | `server/foreground-job.ts` | near-verbatim | Linux `/proc` only; X1 added the `sameGroup` option (from chat's reader-dsh copy, now removed) |
| `packages/hc-client/src/testing.ts` | `devswha/ovis` | `741a7f1d` | `scripts/test-hc.ts` | port | node spawn; `assertPrivateRuntime`, `startTestCore`, `testHcBin` added |
| `packages/hc-client/test/connection.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/connection.test.ts` | port | vitest; S1 §12 probe cases as specs |
| `packages/hc-client/test/events.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/event-stream.test.ts` | near-verbatim | vitest |
| `packages/hc-client/test/core-model.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-model.test.ts` | near-verbatim | vitest |
| `packages/hc-client/test/event-lines.spec.ts` | `herdrdev/herdr-app` | `3e6d564` | `src/hc.rs` | port | the Rust reducer tests in vitest |
| `packages/hc-client/test/live.rt.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/live.test.ts` | port | against a private 0.1.22 core under runtime-test; adapter and layout cases left out |
| `packages/hc-client/test/conformance/session.ts` | `herdrdev/herdr-core` | `v0.1.22` | `crates/herdr-core/tests/common/mod.rs` | port | Session on startTestCore, API calls through HcConnection, the leak check of its Drop; fake_ssh, executable, write_new_build and the watchdog left out (Z9) |
| `packages/hc-client/test/conformance/framed.ts` | `herdrdev/herdr-core` | `v0.1.22` | `crates/herdr-core/tests/common/framed.rs` | port | raw framed client on hc-client's frame codec; the Viewer attaches through HcConnection.open and keeps raw bytes, no ghostty screen (Z9) |
| `packages/hc-client/test/conformance/m0.rt.spec.ts` | `herdrdev/herdr-core` | `v0.1.22` | `crates/herdr-core/tests/m0.rs` | port | 8 cases: plain lines, framed hello, connect over stdio, the vendored schema equals `hc schema` and `rpc.discover`, error codes, identity across restarts; 5 cases dropped, listed in the file (Z9) |
| `packages/hc-client/test/conformance/m3.rt.spec.ts` | `herdrdev/herdr-core` | `v0.1.22` | `crates/herdr-core/tests/m3.rs` | port | 6 cases: status words and turns, events in seq order, filters, `missed`, framed event channels, a core crash; 2 cases dropped, listed in the file (Z9) |
| `packages/hc-client/test/conformance/m4.rt.spec.ts` | `herdrdev/herdr-core` | `v0.1.22` | `crates/herdr-core/tests/m4.rs` | port | 13 cases: settle, paste and `started`, blocked and `if` refusals (CLI exit codes too), person drafts, abandoned and `$/cancelRequest` sends, keys, interrupt; 6 cases dropped, listed in the file (Z9) |
| `packages/hc-client/test/conformance/m5.rt.spec.ts` | `herdrdev/herdr-core` | `v0.1.22` | `crates/herdr-core/tests/m5.rs` | port | all 10 cases, `hc wait` as terminal.wait on the framed client with the sends' caller (Z9) |
| `packages/hc-client/src/hc-api.generated.ts` (Ovis copy) | `devswha/ovis` | `741a7f1d` | `server/herdr-core/hc-api.generated.ts` | dropped | generated from hc 0.1.18; regenerated from 0.1.22 instead |
| `packages/hc-client` (Herdr v1 emulator) | `devswha/ovis` | `741a7f1d` | `server/herdr-core/adapter.ts` | dropped | the floor speaks hc directly (Tom: no Herdr v1 emulation) |
| `packages/hc-client` (layout) | `devswha/ovis` | `741a7f1d` | `server/herdr-core/layout-ops.ts` | dropped | layout belongs to Imagine and Domicile; with `layout-doc.ts`, `pin-label.ts`, `seen-label.ts` |
| `packages/hc-client` (browser attach) | `devswha/ovis` | `741a7f1d` | `server/herdr-core/attach-session.ts` | dropped | xterm.js concerns; kitty runs `herdr-core attach` |
| `packages/core/src/**` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/core/**` | verbatim | the 15 core files; only the header line added (F1) |
| `packages/core/LICENSE` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `LICENSE` | verbatim | the donor's MIT notice beside the verbatim core (F1) |
| `packages/floor/LICENSE` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `LICENSE` | verbatim | the donor's MIT notice beside the lifted floor files (F5) |
| `packages/core/test/core-engine.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/core-engine.spec.ts` | near-verbatim | import path only (F1) |
| `packages/core/test/stage.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/stage.spec.ts` | near-verbatim | import path only (F1) |
| `packages/store/src/store.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/store.ts` | port | schema `floor-1` read read-only before any write, foreign files refused; `event` table, `appendEvent`, `pruneEvents`; settings parsed by the floor's registered schema (F1) |
| `packages/store/src/store-read.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/store-read.ts` | near-verbatim | imports; `events` and `recentEvents` readers added (F1) |
| `packages/store/src/effects.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/effects.ts` | near-verbatim | imports (F1) |
| `packages/store/src/versions.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/versions.ts` | near-verbatim | imports (F1) |
| `packages/store/src/cache.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/cache.ts` | verbatim | (F1) |
| `packages/store/src/kv.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/kv.ts` | port | dshd, GitHub, Feishu, legacy-queue families dropped; `hc-binding:`, `worker-binding:` added; floor-owned value types via `FloorTypes` augmentation (F1) |
| `packages/store/src/lock.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/infra/lock.ts` | verbatim | (F1) |
| `packages/store/src/paths.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/infra/paths.ts` | port | package name and start URL passed by the caller (F1) |
| `packages/store/src/health.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/infra/health.ts` | near-verbatim | `Health` declared here instead of imported from `sources/host.ts` (F1) |
| `packages/store/src/text.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/infra/text.ts` | verbatim | (F1) |
| `packages/store/src/events.ts` | `mvschwarz/openrig` | `0c9c28241` | `daemon/src/db/migrations` (`queue_transitions`) | concept | an append-only log of every change, written with the change; pruned, not archived (F1) |
| `packages/store/test/store.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/store.spec.ts` | port | migration and views cases dropped; floor-1 marker; stand-in settings schema (F1) |
| `packages/store/test/effects.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/effects.spec.ts` | near-verbatim | imports (F1) |
| `packages/store/test/async.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/async.ts` | near-verbatim | `deferred` only (F1) |
| `-` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/migration.ts` | dropped | fresh database, no import or migrate (resolution 4) (F1) |
| `packages/chat/send/src/text.ts` | `devswha/ovis` | `741a7f1d` | `server/core/composer.ts` | port | C6: closeMention and closeBackslash verbatim, the typed-line limits; pendingText ported to prepareText with withoutTrailingBreaks and the message control set of `shared/launch-rules.ts` |
| `packages/chat/send/src/queue.ts` | `devswha/ovis` | `741a7f1d` | `docs/agent-commands.md` | concept | C6: the three send contracts (never retry an uncertain send, nothing typed after a disconnect, an outcome only on evidence tied to that send), restated over hc terminal.send; no code taken |
| `packages/floor/prompts/**` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `prompts/` | port | the role prompts; source-neutral (no GitHub, Feishu, PRs, DSH Sessions); `cli.md` dropped (F5) |
| `packages/floor/src/app/views/**` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/views/` | near-verbatim | no setup state or problems, no chat link cache, `THREAD_FILTERS` in `threads.ts`, `workerSessionId` from `executor/brief.ts` (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `.gitignore` | dropped | workspace files are F0's |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `README.md` | dropped | superagent docs |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `SETUP.md` | dropped | account setup |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `cordis.patch.yml` | dropped | the floor's profile layers are F4's and F17's |
| `docs/upstream/000-philosophy.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/000-philosophy.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/001-domain.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/001-domain.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/002-authorization.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/002-authorization.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/003-execution.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/003-execution.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/004-prompts.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/004-prompts.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/005-panel.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/005-panel.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/006-deployment.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/006-deployment.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/007-architecture.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/007-architecture.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/008-cookbook.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/008-cookbook.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/upstream/009-workflows.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/009-workflows.md` | verbatim | kept for reference, provenance in `docs/upstream/README.md` (Z5) |
| `docs/concepts.md` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `docs/001-domain.md` | concept | the domain's flow and terms (Source, Trigger, Thread, Eval, Ticket, Assignment, report) restated for the floor in nine sections from this repository's code; no sentence copied (Z16) |
| `packages/floor/src/brain-plugin.ts` | `mvschwarz/openrig` | `0c9c28241` | `packages/cli/src/commands/discover.ts` | pending | `worker.discover` (`agency discover`): list hc terminals the floor has not bound, for `agency adopt`; cut on 26 Nov (CHECKIN-1, F18 shrunk), the verb answers not_found |
| `packages/floor/src/brain-plugin.ts` | `mvschwarz/openrig` | `0c9c28241` | `packages/cli/src/commands/seat.ts` (seat handover) | pending | `worker.handover` (`agency handover <worker> --to <name>`): hand a standing worker to a successor; cut on 26 Nov (CHECKIN-1, F18 shrunk), the verb answers not_found |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `examples/mixed-cloud.workflow.js` | dropped | DSH cloud pairs |
| `packages/service/examples/profile/**` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `examples/profile.cordis.patch.yml` | concept | a commented profile layer that turns optional Sources on, written for the floor's rows (`source-scheduled`, `source-intent`, `webserver`); no line copied (F17, which took Z14) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/client.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/dshd-DuBJEce8.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/feishu-BUmK12m8.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/feishu-watch.d.ts` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/feishu-watch.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/github-pull-D6NYehEa.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/github-watch.d.ts` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/github-watch.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/index.d.ts` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/index.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/intake-hOCG3_fv.d.ts` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/kind-DNw9UIsp.d.ts` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/kv-BVQySjF0.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/lock-YabPmt4q.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/poll-DAUMch_y.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/scheduled-watch.d.ts` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/scheduled-watch.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/workflow.d.ts` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `lib/workflow.js` | dropped | build output |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `locale/en.json` | dropped | the panel is server-rendered English in `packages/web/src/panel.ts`; no locale table (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `locale/zh.json` | dropped | the panel is server-rendered English in `packages/web/src/panel.ts`; no locale table (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `package.json` | dropped | workspace files are F0's |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `pnpm-lock.yaml` | dropped | workspace files are F0's |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `pnpm-workspace.yaml` | dropped | workspace files are F0's |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `prompts/cli.md` | dropped | gh and lark-cli usage notes |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `scripts/dsh-superagent` | dropped | the service script; the floor runs as `agency serve` (F4, F17) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `skills/dsh-superagent-feishu/SKILL.md` | dropped | no bundled Source skills |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `skills/dsh-superagent-github/SKILL.md` | dropped | no bundled Source skills |
| `packages/floor/src/admission.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/admission.ts` | near-verbatim | imports re-pointed (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/api.ts` | dropped | the typed route table of the React client; the floor API is plain JSON (`packages/web/src/api.ts`, which keeps `TICKET_FILTERS`) (F16) |
| `packages/floor/src/app/assessor.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/assessment.ts` | port | `QueueAssessor`: candidates go out by a durable `assessment` effect that waits (`Later`) while no brain takes them; `decideFromPerson`; the run-node rule refused; the eval schemas went to `tools/main.ts` (F13); no dsh Agent or images (F8) |
| `packages/floor/src/app/cards.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/cards.ts` | near-verbatim | no PR number on a ticket card; helpers from `executor/brief.ts` (F5) |
| `packages/floor/src/app/context.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/context.ts` | port | the prompt builders only: no Source skills, CLI notes or DSH transcript projection (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/delivery.ts` | dropped | DSH Session delivery; the brain inbox is `app/brain-inbox.ts` |
| `packages/floor/src/app/execution-environment.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/execution-environment.ts` | near-verbatim | variables `AGENCY_TICKET_DIR`, `AGENCY_TICKET_NAME`, `AGENCY_TICKET`; `Machine` for `Deployment` (F5) |
| `packages/web/src/api.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/http.ts` | port | the read-only GET subset under `/api/floor` (overview, threads, tickets, a ticket, workers, views) as one dispatcher over the runtime; no writes, setup, prompts, settings, search or decisions; routes through `@factory-floor/webserver/route` (F16) |
| `packages/floor/src/app/links.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/links.ts` | near-verbatim | synchronous `sourceLink` (no chat AppLink lookup); `LinkHost` without repository/chat links (F5) |
| `packages/floor/src/app/notices.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/notices.ts` | near-verbatim | "main Session" is the brain; `triggerMessage` from `executor/brief.ts` (F5) |
| `packages/floor/src/app/outbox.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/outbox.ts` | near-verbatim | no Feishu text check (F5) |
| `packages/floor/src/app/passes.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/passes.ts` | near-verbatim | no setup gate (`configured`) (F5) |
| `packages/floor/src/app/prompts.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/prompts.ts` | port | no bundled Source skills or setup wait; skill prefix `agency-`; the brain told through `BrainInbox` (F5) |
| `packages/floor/src/app/resources.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/resources.ts` | port | Store-backed resources only: no chat or code-host originals, model catalogue or transcripts (F5) |
| `packages/floor/src/app/retry-health.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/retry-health.ts` | verbatim | (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/role-models.ts` | dropped | no per-role models; a recipe routes (F9) |
| `packages/floor/src/runtime-types.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/runtime.ts` | port | the public surface as `FloorRuntime` and its parts' interfaces; no Sessions, setup or deployment (F5) |
| `packages/floor/src/app/composition.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/runtime.ts` | port | `FloorComposition` implements `FloorRuntime` in the donor's wiring order; an `event` row per domain event, the daily `event-prune`, the executor as a factory, `runtime.workers` from bindings; no Sessions, setup or deployment (F8) |
| `packages/floor/src/app/brain-inbox.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/sessions.ts` | port | renamed: only `relay`, `notify`, `delivery`, over `Effects`; the rest of Sessions dropped (F5) |
| `packages/floor/src/app/settings-history.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/settings-history.ts` | near-verbatim | no role-model or blocked-command change codes (F5) |
| `packages/floor/src/app/settings.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/settings.ts` | port | no role-model check, setup restart, account guard or command shims; `BrainInbox` for Sessions (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/setup.ts` | dropped | no account setup; the host facts are `Machine` |
| `packages/floor/src/app/skill-files.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/skill-files.ts` | port | prompts only, read from this package by module URL; a leading HTML comment is not prompt text (F5) |
| `packages/floor/src/app/source-context.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/source-context.ts` | near-verbatim | `machine` for `deployment`; no setup gate or setup problems (F5) |
| `packages/floor/src/app/tools/executor.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/tools/executor.ts` | near-verbatim | no PR claim; a blocked report needs `human_action`; `BrainInbox` (F5) |
| `packages/floor/src/app/tools/main.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/tools/main.ts` | port | the brain set without the DSH Agent, Sessions or Context; `AssessmentSchema` and `EvalReadSchema` (no image, file or directory reads) from `src/app/assessment.ts`; reserved rules refused; Source-neutral descriptions (F13) |
| `packages/floor/src/app/tools/tool.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/tools/tool.ts` | near-verbatim | imports re-pointed (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/client/**` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/deployment.ts` | dropped | replaced by the new `src/machine.ts` (`Machine`, `Recipe`, `Owner`) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/background.ts` | dropped | DSH background jobs |
| `packages/floor/src/executor/brief.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dsh.ts` | port | the pure brief helpers, with `composeBrief` and `inherited` from `src/executor/dshd.ts` and `WorktreeNameSchema` from `src/app/assessment.ts` (F5) |
| `packages/floor/src/executor/slots.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dsh.ts` | near-verbatim | `WorkerSlots` only (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dshd-cli.ts` | dropped | the dshd unit CLI |
| `packages/floor/src/executor/recipes.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dshd-config.ts` | port | the dshd block became the executor tunables (floor.jsonc `executor`); recipe argv placeholders, the `passEnv` credential refusal, CONWIP recipe caps, `recipeProblems` and the launch snapshot; F8's `floor-config.ts` parses the recipes themselves (F9) |
| `packages/floor/src/executor/route.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dshd-route.ts` | port | renamed: `selectRecipe` over `Machine.recipes`; `recipe` wins over its alias `pair` (F5) |
| `packages/floor/src/executor/summary.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dshd-summary.ts` | port | renamed: the no-answer summary of an hc worker (F5) |
| `packages/floor/src/executor/usage.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dshd.ts` | port | `usageValue`, `addUsage`; `TokenUsage` is the Store's (F5) |
| `packages/floor/src/executor/hc-executor.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dshd.ts` | port | the dshd skeleton (launch effect, frozen binding before the call, bind in one transaction, watch, settle, stop, rm, resume, brief sweep) on HcPort: guarded delivery, events plus poll, nudges, CONWIP admission, an infrastructure budget, launch tokens (F9) |
| `packages/floor/src/executor/verdict.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dshd.ts` | port | `verdictOf` reads an hc terminal (state, reason, exit code, labels, core id); each verdict's settlement and budget made explicit (F9) |
| `packages/floor/src/executor/nudge.ts` | `mvschwarz/openrig` | `0c9c28241` | `packages/daemon/src/domain/queue-stuck-sweep.ts` | concept | the wake ladder as one `hc-nudge` effect: remind an idle worker with no report, at most `idleNudgeMax` times, never end its Ticket (F9) |
| `packages/floor/src/executor/hc-executor.ts` | `mvschwarz/openrig` | `0c9c28241` | `packages/daemon/src/domain/workflow-boot-sweep.ts` | concept | `resume` reports what it found (adopted, relaunched, cut, swept) and never advances state to report it (F9) |
| `packages/floor/src/executor/port.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/port.ts` | port | explicit `ExecutorPort` interface (F5) |
| `packages/floor/src/index.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/index.ts` | port | the `orchestrator` Cordis plugin: floor.jsonc into the Machine, start or exit 1, `floor/worker-launch` waterfall and worker events declared (F8) |
| `packages/floor/src/infra/commands.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/infra/commands.ts` | port | `run`, `git`, `CliError`, `commandError`, `Tally`, `validItems` only; no `gh`/`lark-cli`/`Deployment` (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/infra/environment.ts` | dropped | code-host credential helper and worker git config |
| `packages/floor/src/limits.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/limits.ts` | verbatim | (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/navigation.ts` | dropped | opens DSH Sessions |
| `packages/floor/src/policy.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/policy.ts` | near-verbatim | role models and blocked worker commands dropped; imports re-pointed (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/setup.ts` | dropped | no account setup |
| `packages/floor/src/sources/admission-context.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/admission-context.ts` | verbatim | (F5) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/feishu-channel.ts` | dropped | no Feishu Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/feishu-image.ts` | dropped | no Feishu Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/feishu-loops.ts` | dropped | no Feishu Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/feishu-read.ts` | dropped | no Feishu Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/feishu-trigger.ts` | dropped | no Feishu Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/feishu.ts` | dropped | no Feishu Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/github-channel.ts` | dropped | no GitHub Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/github-pull.ts` | dropped | no GitHub Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/github-read.ts` | dropped | no GitHub Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/github-trigger.ts` | dropped | no GitHub Source (P2 §1.3) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/github.ts` | dropped | no GitHub Source (P2 §1.3) |
| `packages/floor/src/sources/host.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/host.ts` | near-verbatim | `machine` for `deployment`; no `configured`/`problem`; health texts `sourceOff`, `pollFailures` (F5) |
| `packages/floor/src/sources/kind.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/kind.ts` | near-verbatim | `Machine` for `Deployment`; no images, dsh `Agent` or repository/chat link inputs (F5) |
| `packages/floor/src/sources/poll.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/poll.ts` | near-verbatim | imports re-pointed (F5) |
| `packages/floor/src/sources/registry.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/registry.ts` | near-verbatim | `link(channel)` without link inputs; no thread images (F5) |
| `packages/floor/src/sources/scheduled.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/scheduled.ts` | port | record `recipe` with `pair` as alias; `Machine` for `Deployment`; inbox default `<stateDir>/inbox/scheduled`; `AGENCY_SCHEDULED_*`; no setup gate (F10) |
| `packages/floor/src/sources/workflow-backend.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/workflow-backend.ts` | near-verbatim | imports re-pointed; `TicketWaiter.forget` for an aborted run; doc lines for run-node admission (F10) |
| `packages/floor/src/sources/workflow-runs.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/workflow-runs.ts` | port | `recipe` for `pair` (alias on start); usage from `hc-binding:`; `abort`, `trace`, per-run stop; no setup gate; satisfies `WorkflowToolRuns` (F10); no Source `concurrency` passed on |
| `packages/floor/src/sources/workflow-store.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/workflow-store.ts` | near-verbatim | `WorkflowRun.recipe` for `pair` (F5) |
| `packages/floor/src/sources/workflow-tools.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/workflow-tools.ts` | near-verbatim | `recipe` with `pair` alias; `WorkflowToolRuns` interface instead of importing `workflow-runs.ts` (F5); `orchestrator_workflow_abort` and `_trace` (F10) |
| `packages/floor/src/sources/workflow-trigger.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/workflow-trigger.ts` | near-verbatim | `routeRecipe`; labels `floor.run`, `floor.node` (F5) |
| `packages/floor/src/sources/workflow.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/workflow.ts` | port | Config `recipe`; nodes admitted by their run, not an Eval; failure relay to the brain; plugin `source-workflow` (F10); no Config `concurrency` |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/admission-context.spec.ts` | dropped | its cases read Feishu and GitHub threads; the module is lifted verbatim |
| `packages/floor/test/composition-assessor.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/assessment.spec.ts` | port | the donor's source-agnostic cases on the composition with a test Source kind; repository-file reads dropped (F8) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/background.spec.ts` | dropped | DSH background jobs |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/bundle-patch.spec.ts` | dropped | DSH bundle patch |
| `packages/floor/test/lifted/cache.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/cache.spec.ts` | near-verbatim | `TextCache` from `@factory-floor/store` (Z8) |
| `packages/floor/test/lifted/cards.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/cards.spec.ts` | port | the prompt-rule table on the source-neutral prompts (6 rows of deleted text dropped, 6 re-pointed at new wording); cards on a `direct` Thread, no PR number (Z8) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/class-docs.spec.ts` | dropped | repository doc lint |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/client.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| `packages/floor/test/lifted/commands.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/commands.spec.ts` | port | the cases of `run`, `git`, the environment, signals, error shapes and `validItems`; 14 account-CLI and channel cases dropped (Z8) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/controls.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/delivery.spec.ts` | dropped | DSH Session delivery |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/deployment.spec.ts` | dropped | account setup |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/docs.spec.ts` | dropped | superagent docs |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/draft.spec.ts` | dropped | code-host draft PRs |
| `packages/floor/test/hc-executor.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/dshd-briefs.spec.ts` | concept | brief cases re-expressed in the hc executor spec: the brief in argv, a file past `briefArgvMaxChars` or for `{briefFile}` (F9) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/dshd-cleanup.spec.ts` | dropped | dshd units |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/dshd-cli.spec.ts` | dropped | dshd units |
| `packages/floor/test/hc-executor.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/dshd-executor.spec.ts` | port | the spec pattern (real Store and Engine, a fake worker runtime, the test as the brain) over FakeHc (F9) |
| `packages/floor/test/verdict.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/dshd-outcome.spec.ts` | port | the hc verdict table row by row, and each verdict's settlement (F9) |
| `packages/floor/test/recipe-route.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/dshd-route.spec.ts` | port | `selectRecipe` routes, plus `recipes.ts` tunables, placeholders and refusals (F9) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/engine.spec.ts` | dropped | the Runtime-level engine cases; core's are F1's `core-engine.spec.ts` |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/environment.spec.ts` | dropped | code-host credentials |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/feishu-image.spec.ts` | dropped | no Feishu Source |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/feishu-read.spec.ts` | dropped | no Feishu Source |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/deployment.ts` | dropped | `testMachine` in `test/fixture.ts` replaces it |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/dshd-0.1.0.ts` | dropped | dshd |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/dshd-host.ts` | dropped | dshd |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/fake-dshd.ts` | dropped | dshd (the testkit fake worker is Z3's) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/git.ts` | dropped | code-host git fixture |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/host.ts` | dropped | the in-process DSH Runtime fixture; only its restart idea is in `test/fixture.ts` |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/panel-server.ts` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/panel.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| `packages/floor/test/sources/fixtures/scheduled-occurrence-v1.json` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/scheduled-occurrence-v1.json` | verbatim | the two v1 occurrence records (F10) |
| `packages/floor/test/sources/workflow-host.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/workflow.ts` | port | the workflow half, on `test/fixture.ts`; no seeded settings, the run admits its nodes (F10); a person's hold, requeue, a waiting admission, `neverStopped` (Z12) |
| `packages/floor/test/sources/workflow-source.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-zero-dispatch.spec.ts` | port | the Source-level zero-dispatch case, beside F10's run-node, resume, abort and tool cases (F10) |
| `packages/floor/test/fixture.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/fixtures/workflow.ts` | port | renamed: any Source, no seeded settings, the test as the brain, a stand-in executor with N slots, restart on the same Store (F5) |
| `packages/floor/test/lifted/followups.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/followups.spec.ts` | port | over the composition (`testFloor`) and the chat test kind, the test as the brain; the model-turn case dropped, listed in the file (Z7) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/github-read.spec.ts` | dropped | no GitHub Source |
| `packages/floor/test/lifted/health.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/health.spec.ts` | port | on the composition (`testFloor`) with a stand-in brain for `relay` and `notice` and a probe Source kind for replies (Z8) |
| `packages/web/test/web.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/http.spec.ts` | port | the floor routes on a WebServer at port 0 over the real composition with a stand-in hc: shapes, health, Host and Origin refusal, 405 on writes, SSE end on dispose, panel escaping (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/index.spec.ts` | dropped | the DSH plugin entry; F8 specs its own |
| `packages/floor/test/tools.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/kind-tools.spec.ts` | concept | a registered kind's tools join the brain set while it is registered: one case of `tools.spec.ts` (F13) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/locales.spec.ts` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/markdown.spec.ts` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/marks.spec.ts` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/migration.spec.ts` | dropped | no migration (schema floor-1) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/model-surface.spec.ts` | dropped | DSH model catalogue |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/navigation.spec.ts` | dropped | DSH Sessions |
| `packages/floor/test/lifted/outbox.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/outbox.spec.ts` | port | on the composition (`testFloor`) with a probe Source kind instead of the chat CLI (Z8) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-deployment.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-eval.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-execution.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-overview.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-panel.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-prompts.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-settings.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-source.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/panel-trigger.spec.tsx` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| `packages/floor/test/lifted/passes.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/passes.spec.ts` | near-verbatim | no `configured` gate; a `direct` Trigger (Z8) |
| `packages/floor/test/lifted/policy.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/policy.spec.ts` | port | the Policy's generic cases over the chat and tracker test kinds; 7 migration and kind-specific cases dropped, listed in the file (Z7) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/prompt-config.spec.ts` | dropped | its cases run through the DSH Runtime; Z8 ports `prompts.spec.ts` |
| `packages/floor/test/lifted/prompts.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/prompts.spec.ts` | near-verbatim | no setup wait, no bundled Source skills; `AGENCY_*` variables; a Store with the floor settings (Z8) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/queue.spec.ts` | dropped | the DSH Session queue |
| `packages/floor/test/lifted/registry.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/registry.spec.ts` | port | every case over the chat and tracker test kinds; image, Feishu-label and lark-cli assertions dropped, listed in the file (Z7) |
| `packages/floor/test/lifted/chat-kind.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/feishu.ts` | port | a network-free chat-shaped test kind: scope, reply check, admission rows, search terms, reply parent and Policy part only (Z7) |
| `packages/floor/test/lifted/tracker-kind.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/sources/github.ts` | port | a network-free tracker-shaped test kind: config defaults, receiving scopes, admission rows, search and Policy part only (Z7) |
| `packages/floor/test/lifted/retry-health.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/retry-health.spec.ts` | near-verbatim | a model message as a plain `RetryHealthEvent` literal, no DSH llm or session packages (Z8) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/role-models.spec.ts` | dropped | no role models |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/runtime-concurrency.spec.ts` | dropped | dsh worker Sessions, their background jobs and subagents; the hc executor's specs (F9) cover launch slots and the floor's own concurrency (F8) |
| `packages/floor/test/composition.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/runtime.spec.ts` | port | the runtime cases that hold without dsh Sessions, on the F5 fixture and a stand-in executor (F8) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/scheduled-e2e.spec.ts` | dropped | DSH runtime end to end; the floor's e2e is F17's |
| `packages/floor/test/sources/scheduled-source.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/scheduled-source.spec.ts` | port | all 46 cases on the floor's parts: `Machine`, `recipe` (its alias `pair`), `AGENCY_SCHEDULED_*`, the 006 rule from `docs/upstream`; one case keeps only its sourceOff half, as there is no setup gate (Z13 by Z12) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/service-script.spec.ts` | dropped | the service script |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/settings.spec.ts` | dropped | its cases run through the DSH Runtime and Sessions; F8 specs settings through the composition |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/sources.spec.ts` | dropped | Feishu and GitHub Source cases |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/styles.spec.ts` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/timeline.spec.ts` | dropped | the React panel and its specs; Z15 is cut, the panel is server-rendered HTML (`packages/web/src/panel.ts`) (F16) |
| `packages/floor/test/tools.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/tools.spec.ts` | port | the tool sets by caller identity on the F5 fixture: own-Ticket binding, the blocked refusal, a replaced Assignment, the reserved rule, routing (F13) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/views.spec.ts` | dropped | needs the donor's seeded DSH fixture; `packages/web/test/web.spec.ts` reads the views through the API on the composition (F16) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-agent-budget.native.mjs` | dropped | native DSH against a fake model server; the floor's end to end is F20's (Z12) |
| `packages/floor/test/sources/workflow-agent-budget.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-agent-budget.spec.ts` | port | all 4 cases on `workflow-host.ts`, the run admits its nodes; the interpreter case on `runWorkflow` and `MockBackend` (Z12) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-dshd-e2e.spec.ts` | dropped | dshd end to end; the floor's e2e is F17's |
| `packages/floor/test/sources/workflow-journal.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-journal.spec.ts` | near-verbatim | imports re-pointed, the floor's Store file (Z12) |
| `packages/floor/test/sources/workflow-run.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-run.spec.ts` | port | all 23 cases on `workflow-host.ts` with no seeded settings: the run admits each node, a held node is a person's hold before the admission ran (Z12) |
| `packages/floor/test/sources/workflow-start.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-start.spec.ts` | port | all 21 cases: `recipe` for `pair`, the setup-gate halves are the floor's `ready`, the plugin entry on a 4.1 `Context` with a stand-in `orchestrator` (Z12); the Config has no `concurrency`, and one case shows the key refused |
| `packages/floor/test/sources/workflow-terminal-failure.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-terminal-failure.spec.ts` | near-verbatim | the relay is the brain inbox's `relay` effect through `RunsHooks.relayFailure` (Z12) |
| `packages/floor/test/sources/workflow-window.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow-window.spec.ts` | port | 5 of 7 cases: a person's hold and a waiting `node-admit` effect stand for the brain's hold and silence; W2b and W2e dropped, a node's Eval is never delivered so it never times out (Z12) |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tools/package-workflow-runtime.mjs` | dropped | DSH packaging |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tsconfig.json` | dropped | workspace files are F0's |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tsdown.config.ts` | dropped | no bundling |
| — | `mecattaf/dsh-superagent-prototype` | `27e244b` | `vitest.config.ts` | dropped | workspace files are F0's |
| `packages/floor/src/conwip.ts` | `agency-agency/substrate` | `6e6a722` | `packages/planning/src/heuristics/conwip.ts` | port | effect `Option` to `undefined`; axes floor, recipe, namespace; `heldBy` text (Z1) |
| `packages/floor/test/conwip.spec.ts` | `agency-agency/substrate` | `6e6a722` | `packages/planning/test/conwip.test.ts` | port | plain vitest cases, no effect or fast-check (Z1) |
| `packages/chat/approvals/bin/approval-relay.mjs` | `devswha/ovis` | `741a7f1d` | `server/approvals/relay.ts` | port | C5: plain Node ESM with only `node:` imports; seal label `factory-floor approvals seal`; the preload guard also reads `NODE_OPTIONS` and Node's loader flags; a usage error exits 1, never 2; the hub imports its wire functions |
| `packages/chat/approvals/src/hub.ts` | `devswha/ovis` | `741a7f1d` | `server/approvals/hub.ts` | port | C5: pane is a worker; no named pipe; a socket path over 100 bytes falls back to `$XDG_RUNTIME_DIR/ff-approvals-<hash>/`; the relay is the package's own; `release()` for the hc status leaving blocked; held requests carry tool, title and time; `holds`, `showsOnly`, `answer`, `decision` dropped |
| `packages/chat/approvals/src/claude.ts` | `devswha/ovis` | `741a7f1d` | `server/approvals/claude.ts` | near-verbatim | C5: deny message names factory-floor; cards carry tool and dialog title; `permissionDecision` dropped |
| `packages/chat/approvals/src/settings-file.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-settings-file.ts` | near-verbatim | C5: `settingsFile` and its folder and entry checks only; the Windows parts dropped |
| `packages/chat/approvals/src/version.ts` | `devswha/ovis` | `741a7f1d` | `shared/agent-catalog.ts` | near-verbatim | C5: `parseVersion` (numeric) and `meetsMinVersion` only; `readVersion` and `cachedVersionReader` are factory-floor's |
| `packages/chat/approvals/test/hub.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/approvals/hub.test.ts` | port | C5: bun:test to vitest, Bun.spawn to node:child_process; the named-pipe case replaced by the socket fallback; new release, hold, held-time and launch-cap cases |
| `packages/chat/approvals/test/claude.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/approvals/claude.test.ts` | port | C5: bun:test to vitest; the screen-dialog cases dropped, cards settle by id; the bunfig case is its Node equivalent |
| `packages/chat/approvals/fixtures/claude-hook-events-2.1.330.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/claude-hook-events-2.1.330.jsonl` | verbatim | C5: recorded by Ovis on Claude Code 2.1.330 |
| `packages/chat/approvals/fixtures/claude-permission-mode-hooks-2.1.330.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/claude-permission-mode-hooks-2.1.330.jsonl` | verbatim | C5: recorded by Ovis on Claude Code 2.1.330 |
| `packages/chat/approvals/fixtures/claude-result-hooks-2.1.330.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/claude-result-hooks-2.1.330.jsonl` | verbatim | C5: recorded by Ovis on Claude Code 2.1.330 |
| `packages/floor/src/closure.ts` | `mvschwarz/openrig` | `0c9c28241` | `packages/daemon/src/domain/hot-potato-enforcer.ts` | concept | closure reasons re-expressed as `<reason>[:<target>]`, no code copied (Z2) |
| `packages/floor/src/views-sql.ts` | `mvschwarz/openrig` | `0c9c28241` | `packages/daemon/src/domain/view-projector.ts` | concept | a view is one named SQL query that `--sql` prints; the five queries written from S4 §5 against `core/model.ts`, no code copied (F12) |
| `packages/control/src/handlers/identity.ts` | `mvschwarz/openrig` | `0c9c28241` | `packages/daemon/src/routes/require-sender-identity.ts` | concept | the caller resolved from its terminal through the floor's binding and proved by a launch token; a Ticket id a worker sends is never trusted, no code copied (F12) |
| `packages/control/src/relay.ts` | `agency-agency/imagine` | `4ad7578` | `src/imagine/SessionCatalogue.ts` | concept | the relay frames a rail reads over SSH from `<relay> --watch`: NDJSON `snapshot`, `upsert`, `remove` with `epoch` and `seq`, the row fields and the reader's rules (ids, revisions, no gap), restated for the floor's workers; no code copied (F31) |
| `packages/control/test/relay.spec.ts` | `agency-agency/imagine` | `4ad7578` | `src/imagine/SessionCatalogue.ts` | concept | the reader's `receiveCatalogue` rules re-expressed as the spec's oracle for every frame a watcher gets; no code copied (F31) |
| `packages/cli/src/verbs.ts` | `mvschwarz/openrig` | `0c9c28241` | `packages/cli/src/commands` | concept | the `rig`-shaped verb set over a local control socket, each verb with `--json` and hc's exit codes; written against the floor's method table, no code copied (F15) |
| `packages/chat/status/src/words.ts` | `devswha/ovis` | `741a7f1d` | `shared/attention.ts` | port | X1: only chat's word set (no `waiting`) and agentGroup over hc-client's rules; C4's attention.ts and identity.ts copies removed (resolution 14) |
| `packages/chat/status/src/worker.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/snapshot.ts` | port | C4: the card mapping over one WorkerState (stateOf, toWorkerCard, markSeen, harnessOf); X1: the status helpers are hc-client's; K2: WorkerState is hc-client's CoreTerminal |
| `packages/chat/status/src/model.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-model.ts` | port | C4: StatusModel seed/apply with seq; Herdr v1 layout dropped. K2: no longer a duplicate: a view (card change records, events before the first seed, find by name) over hc-client's coreModel |
| `packages/chat/status/src/notify-policy.ts` | `devswha/ovis` | `741a7f1d` | `shared/notify-policy.ts` | port | C4: shouldNotifyStatus and alert prefs; Web Push text dropped |
| `packages/chat/status/src/alert-scheduler.ts` | `devswha/ovis` | `741a7f1d` | `server/push.ts` | port | C4: the alert timing only (DEFAULT_ALERT_TIMING, delays, call-off); no delivery |
| `packages/chat/status/test/attention.spec.ts` | `devswha/ovis` | `741a7f1d` | `shared/attention.test.ts` | port | C4: shown-state table and roll-up cases, vitest |
| `packages/chat/status/test/model.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-model.test.ts` | port | C4: the four core-model cases plus the plan rules, vitest |
| `packages/floor/src/executor/names.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/executor/dshd.ts` | port | `unitName` became `workerName` for hc's 32-character rule, with the cut `fl-<head>-<ticket8>-a<k>` and the fallback `fl-<ticket12>-a<k>` (Z6) |
| `packages/floor/test/names.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/dshd-names.spec.ts` | port | cases for the 32-character hc rule, the cut and the fallback (Z6) |
| `packages/floor/src/executor/names.ts` | `herdrdev/herdr-core` | `v0.1.22` | `crates/herdr-core/src/addr.rs` | concept | `isValidName` and `isIdShaped` re-express `check_name` and `terminals.rs` `id_shaped` (Z6) |
| `packages/webserver/src/index.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/host/webserver/src/index.ts` | near-verbatim | local PeerScope, no TLS, defaultAuth config, loopback default 3082, optional peer on index/resource reads (Z4) |
| `packages/webserver/src/injections.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/host/webserver/src/injections.ts` | verbatim | index injection rows (Z4) |
| `packages/webserver/src/static.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/host/frontend-static/src/index.ts` | near-verbatim | Cordis plugin webserver-static, drop connection service, use defaultAuth and optional peer (Z4) |
| `packages/webserver/test/webserver.spec.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/host/webserver/tests/webserver.spec.ts` | port | direct Context plugin loading without Loader, drop TLS tests, add defaultAuth and SSE dispose coverage (Z4) |
| `packages/webserver/test/static.spec.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/host/frontend-static/tests/frontend-static.spec.ts` | port | direct Context plugin loading with webserver-static without Loader or DSH auth packages (Z4) |
| `packages/webserver/src/route.ts` | `Norman-else/dsh-claude` | `e78e581` | `src/http.ts` | port | `trustedRequest`, `json`, `StreamRegistry`, `readBody`, `registerPluginRoute` kept; a local `deadline` replaces `@deepseek-ai/dsh-timeout`; budgets a parameter checked at registration; the disposer is returned; a reopened stream counts as newest; `memoizeExecutable` dropped (Z11) |
| `packages/webserver/src/route.ts` | `Norman-else/dsh-claude` | `e78e581` | `src/plugin-budget.ts` | port | `ROUTE_BUDGET_MS` (`git` renamed `local`), `RouteBudget`, `CLIENT_GRACE_MS`, `clientBudgetMs`; permits, lanes, multiplex and hand-off constants dropped (Z11) |
| `packages/webserver/test/route.spec.ts` | `Norman-else/dsh-claude` | `e78e581` | `src/http.ts` | port | new spec for the ported discipline: trust, 405/403/413/400/504, disconnect abort, stream eviction, StreamRegistry, disposer (Z11) |
| `packages/chat/model/src/ask-questions.ts` | `devswha/ovis` | `741a7f1d` | `shared/askQuestions.ts` | verbatim | C1: the question-tool reader that toolSummary uses |
| `packages/chat/model/src/tool-summary.ts` | `devswha/ovis` | `741a7f1d` | `server/transcript-records.ts` | near-verbatim | C1: toolSummary with its `record` and `label` helpers only |
| `packages/chat/model/src/tool-summary.ts` | `devswha/ovis` | `741a7f1d` | `server/tool-output.ts` | near-verbatim | C1: trimOutput and its whole-output tools; TOOL_OUTPUT_CHARS from api.ts |
| `packages/chat/model/src/records.ts` | `devswha/ovis` | `741a7f1d` | `server/transcript-records.ts` | near-verbatim | C1: isContextClear (its Claude envelope test also exported as isClearEnvelope), hcNotes, withHcNotes |
| `packages/chat/model/test/records.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/conversation.test.ts` | port | C1: hc-note, isContextClear and trimOutput cases from conversation.test.ts, conversation-history.test.ts, tool-output.test.ts |
| `packages/testkit/src/osc7501.ts` | `herdrdev/herdr-core` | `v0.1.22` | `vendor/ghostty/src/terminal/osc/parsers/program_status.zig` | concept | the OSC 7501 grammar and limits of Ghostty's parser (MIT, vendored by herdr-core), re-expressed as a TypeScript encoder and validator (Z3) |
| `docs/conventions.md` | `deepseek-ai/deepseek-harness` | `4b399c3` | `AGENTS.md` | concept | section "Plugin conventions": the Conventions rules that apply here, restated (Z5) |
| `docs/conventions.md` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/AGENTS.md` | concept | section "Plugin conventions": the harness-package rules that apply here, restated (Z5) |
| `packages/workflow-engine/src/types.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/workflow/workflow/src/types.ts` | port | the workflow seam vocabulary with runtime-types.ts merged in, floor strings for ids, plus NO_PROVIDER and the provider types (Y7 spike); a caller-supplied run id (WK, moved out of experimental) |
| `packages/workflow-engine/src/engine.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/workflow/workflow/src/index.ts` | port | the workflowEngine Service definition made concrete over a pluggable provider (Y7 spike); a caller-supplied run id, a repeated start returns the open run (WK, moved out of experimental) |
| `packages/chat/reader-dsh/src/decoder.ts` | `devswha/ovis` | `741a7f1d` | `server/dsh.ts` | port | C3: projectDsh's fail-closed rules ported into the M4b spike's DshLogDecoder (Tom's own code, the skeleton) |
| `packages/chat/reader-dsh/src/store.ts` | `devswha/ovis` | `741a7f1d` | `server/dsh.ts` | port | C3: store root, launcher match, held-lock binding, authorization, zstd frames, the bounded read; node:zlib for Bun |
| `packages/chat/reader-dsh/src/proc.ts` | `devswha/ovis` | `741a7f1d` | `server/omp-process.ts` | port | C3: processStartTicks, plus processStartedAt and processAlive (process-start.ts); X1: jobProcessesBelow is hc-client's, re-exported |
| `packages/chat/reader-dsh/fixtures/dsh-headless-0.2.1-rc.5.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/dsh-headless-0.2.1-rc.5.jsonl` | verbatim | C3: a recorded dsh session log (Ovis replaced paths and the system prompt) |
| `packages/chat/reader-dsh/fixtures/dsh-tui-0.17.0-dsh-0.2.1-rc.5.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/dsh-tui-0.17.0-dsh-0.2.1-rc.5.jsonl` | verbatim | C3: a recorded dsh-tui session log |
| `packages/chat/reader-dsh/fixtures/dsh-tui-0.19.0-dsh-0.2.2-rc.1-error.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/dsh-tui-0.19.0-dsh-0.2.2-rc.1-error.jsonl` | verbatim | C3: a recorded dsh-tui log whose turn failed on a provider error |
| `packages/chat/reader-codex/src/decoder.ts` | `devswha/ovis` | `741a7f1d` | `server/codex.ts` | port | C3: createCodexTranscriptParser's rules ported into the M4b spike's CodexRolloutDecoder (Tom's own code, the skeleton) |
| `packages/chat/reader-codex/src/rules.ts` | `devswha/ovis` | `741a7f1d` | `server/codex.ts` | near-verbatim | C3: contextOnly, questionReply, the image envelope test, codexCallFailed, codexTurnEnd |
| `packages/chat/reader-codex/src/citations.ts` | `devswha/ovis` | `741a7f1d` | `server/codex.ts` | near-verbatim | C3: withoutMemoryCitations, exported, text unchanged |
| `packages/chat/reader-codex/src/binding.ts` | `devswha/ovis` | `741a7f1d` | `server/codex.ts` | port | C3: ROLLOUT_NAME, interactiveCodexRollout, store containment, header read, open-descriptor scan, CODEX_HOME, resumedThread |
| `packages/chat/reader-codex/fixtures/codex-rollout-headers.json` | `devswha/ovis` | `741a7f1d` | `server/fixtures/codex-rollout-headers.json` | verbatim | C3: sanitized rollout headers with the interactive verdict for each |
| `packages/chat/reader-codex/fixtures/codex-usage-limit-0.167.0-rollout.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/codex-usage-limit-0.167.0-rollout.jsonl` | verbatim | C3: a codex-cli 0.167.0 rollout whose turn ended at the usage limit |
| `packages/chat/reader-claude/src/claude-rules.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-transcript.ts` | port | C2: stop mark, bash and local-command envelopes, control stripping, pastes, task notifications, claudeTurnEnd |
| `packages/chat/reader-claude/src/peer-rules.ts` | `devswha/ovis` | `741a7f1d` | `server/transcript-records.ts` | port | C2: the Claude branch of isContextClear, claudePeerNotice, claudePeerId |
| `packages/chat/reader-claude/src/metadata-rules.ts` | `devswha/ovis` | `741a7f1d` | `server/conversation-metadata.ts` | port | C2: the Claude model, effort and permission-mode rules (family and version patterns from `server/start-screen.ts`) |
| `packages/chat/reader-claude/src/binding.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-store.ts` | port | C2: claudeProjectDir, the PID session record and its procStart check, the no-follow small-file read |
| `packages/chat/reader-claude/fixtures/claude-api-error-2.1.321.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/claude-api-error-2.1.321.jsonl` | verbatim | C2: Ovis's MIT fixture |
| `packages/chat/reader-claude/fixtures/claude-model-2.1.311.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/claude-model-2.1.311.jsonl` | verbatim | C2: Ovis's MIT fixture |
| `packages/chat/web/src/client/work-blocks.ts` | `devswha/ovis` | `741a7f1d` | `src/lib/workBlocks.ts` | near-verbatim | C8: `t()` as identity (templates filled, nothing translated); `turnSkills` and `isTodoTool` inlined; `foldedRequestsMatch` and `todoGroups` dropped |
| `packages/chat/web/src/client/chat-rows.ts` | `devswha/ovis` | `741a7f1d` | `src/lib/chatRows.ts` | near-verbatim | C8: `chatTurnAnchor` inlined from `shared/conversation-search.ts`; `continuesHistory` (gjc) dropped |
| `packages/chat/web` (Ovis PWA components) | `devswha/ovis` | `741a7f1d` | `src/components/ChatView.tsx` | dropped | C8: React and `@legendapp/list` UI; the bare page draws the row model with vanilla DOM |
| `packages/chat/reader-pi/src/decoder.ts` | `devswha/ovis` | `741a7f1d` | `server/transcript-records.ts` | port | Y1: piMessage, piResults, piNotice and the pi branch of the omp/pi transcript parser, as a journal decoder on the spike LineDecoder |
| `packages/chat/send/test/ovis-port-a/agent-input-send.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/agent-input-send.test.ts` | port | Y10: the cases SendQueue and typedLineRoute can express over a fake hc; screen cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-a/input-line-send.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/input-line-send.test.ts` | port | Y10: the cases SendQueue and typedLineRoute can express over a fake hc; screen cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-a/input-receipt.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/input-receipt.test.ts` | port | Y10: the cases SendQueue and typedLineRoute can express over a fake hc; screen cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-a/chat-prompt-guard.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/chat-prompt-guard.test.ts` | port | Y10: the cases SendQueue and typedLineRoute can express over a fake hc; screen cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/card-wait-send.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/card-wait-send.test.ts` | port | Y11: the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/claude-draft-send.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/claude-draft-send.test.ts` | port | Y11: the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/claude-rewind-send.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/claude-rewind-send.test.ts` | port | Y11: the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/codex-data-send.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/codex-data-send.test.ts` | port | Y11: the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/outcome-delivery.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/outcome-delivery.test.ts` | port | Y11: the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/reader-grok/src/decoder.ts` | `devswha/ovis` | `741a7f1d` | `server/acp/updates.ts` | port | Y4: projectUpdates (and grok.ts grokEvent envelope check) as a journal decoder on the spike LineDecoder; fails closed on rewind |
| `packages/chat/reader-grok/fixtures/native-tool.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/grok/native-tool.jsonl` | verbatim | Y4: Ovis fictional capture, unchanged (JSON lines carry no header) |
| `packages/chat/reader-grok/fixtures/native-replay.jsonl` | `devswha/ovis` | `741a7f1d` | `server/fixtures/grok/native-replay.jsonl` | verbatim | Y4: Ovis fictional capture, unchanged (JSON lines carry no header) |
| `packages/chat/reader-opencode/src/decoder.ts` | `devswha/ovis` | `741a7f1d` | `server/opencode.ts` | port | opencodeRecord and opencodeTurns as a journal decoder over an exported row stream (snapshots settle once, rewrites add late tool results); no SQLite, paging or HTTP (Y2) |
| `packages/chat/reader-opencode/src/store.ts` | `devswha/ovis` | `741a7f1d` | `server/opencode.ts` | port | I3: opencodeDatabasePath, storeFlavor, the 1.x load and adaptMessage1 (plus modelID and callID) as rows of the decoder's stream, over node:sqlite read-only; the session lookup by folder and process start and the NDJSON export are new |
| `packages/chat/reader-agy/src/decoder.ts` | `devswha/ovis` | `741a7f1d` | `server/agy.ts` | port | Y3: parseAgyTranscript's step rules, agyEnvelope, the trailing settings block and stepModel as a journal decoder; catalog, rewinds and output refs dropped |
| `packages/chat/reader-agy/test/decoder.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/agy.test.ts` | port | Y3: the parseAgyTranscript and model cases, plus the process-name case of `server/agy-store.test.ts`, as journal and card assertions |
| `packages/chat/status/test/ovis-port/attention.spec.ts` | `devswha/ovis` | `741a7f1d` | `shared/attention.test.ts` | port | Y12: the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/core-model.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-model.test.ts` | port | Y12: the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/first-status-hub.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/first-status-hub.test.ts` | port | Y12: the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/closed-pane-alert.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/closed-pane-alert.test.ts` | port | Y12: the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/claude-status-hub.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/core/claude-status-hub.test.ts` | port | Y12: the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/model/test/ovis-port/conversation-history.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/conversation-history.test.ts` | port | Y13: the history, reset and metadata rules over journal entries (Projector, projectEntries, isContextClear); reader-format cases in NOT-PORTED.md |
| `packages/chat/model/test/ovis-port/conversation-metadata.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/conversation-metadata.test.ts` | port | Y13: the history, reset and metadata rules over journal entries (Projector, projectEntries, isContextClear); reader-format cases in NOT-PORTED.md |
| `packages/chat/reader-claude/test/ovis-port-a/claude-turn-boundaries.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-turn-boundaries.test.ts` | port | Y14: the Claude rule cases over the decoder, claudeTurnEnd and claudeSettings, projected with chat-model; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-a/claude-context.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-context.test.ts` | port | Y14: the Claude rule cases over the decoder, claudeTurnEnd and claudeSettings, projected with chat-model; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-a/claude-api-error.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-api-error.test.ts` | port | Y14: the Claude rule cases over the decoder, claudeTurnEnd and claudeSettings, projected with chat-model; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-a/conversation-metadata.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/conversation-metadata.test.ts` | port | Y14: the Claude rule cases over the decoder, claudeTurnEnd and claudeSettings, projected with chat-model; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-a/project.ts` | `devswha/ovis` | `741a7f1d` | `src/lib/workBlocks.ts` | port | Y14: splitTurn and isProse restated for the specs (chat-web holds the full port) |
| `packages/chat/reader-claude/test/ovis-port-b/incremental.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-incremental.test.ts` | port | Y15: the incremental, hand-back and background-end cases over the decoder and chat-model's Projector; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-b/claude-incremental.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-incremental.test.ts` | port | Y15: the incremental, hand-back and background-end cases over the decoder and chat-model's Projector; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-b/claude-handback.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-incremental.test.ts` | port | Y15: the incremental, hand-back and background-end cases over the decoder and chat-model's Projector; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-b/claude-command-history.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-command-history.test.ts` | port | Y15: the incremental, hand-back and background-end cases over the decoder and chat-model's Projector; it.fails cases are in GAPS.md |
| `packages/chat/reader-codex/test/ovis-port/codex-records.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/codex.test.ts` | port | Y16: the rollout parser cases over the decoder projected by chat-model, records written in both lanes; it.fails cases are in GAPS.md |
| `packages/chat/reader-codex/test/ovis-port/project.ts` | `devswha/ovis` | `741a7f1d` | `src/lib/workBlocks.ts` | port | Y16: splitTurn and isProse restated, with the donor's record builders and parseCodexTranscript as decoder plus projection |
| `packages/chat/invariants/test/samples-pi.ts` | `devswha/ovis` | `741a7f1d` | `server/pi.test.ts` | port | Y17: one synthetic pi conversation in pi's record shapes, for the reader invariants |
| `packages/chat/invariants/test/samples-opencode.ts` | `devswha/ovis` | `741a7f1d` | `server/opencode.test.ts` | port | Y17: synthetic opencode export rows, one set with an unknown row type, for the reader invariants |
| `packages/chat/approvals/test/ovis-port/claude-settings-file.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/claude-settings-file.test.ts` | port | Y18: the settingsFile cases, bun spyOn(fs) as a partial vi.mock of node:fs; settingsFileArgs, claudeSettingsDir and agentStartArgs in NOT-PORTED.md |
| `packages/floor/src/app/standing.ts` | `mvschwarz/openrig` | `0c9c28241` | honest restore (`resumed`, `rebuilt`, `fresh`) | concept | `agency up --plan\|--existing\|--fresh`: a live terminal with the bound pid is resumed, a lost one with a recorded thread and a resume argv is rebuilt, any other starts fresh only when asked; no code copied (F18) |
| `packages/floor/src/app/brain.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/app/sessions.ts` (`relay` and `notice` handlers) | concept | the ordered `relay` and `notice` handlers and the candidate deliverer re-expressed as one-line JSON typed into the brain's hc terminal while its OSC 7501 word is idle or done; no DSH AgentDelivery (F18) |
| `packages/agency/error/src/index.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/util/error/src/index.ts` | near-verbatim | K0: HarnessError renamed to AgencyError and module JSDoc updated to `@agency/error` |
| `packages/agency/atomic-write/src/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/util/atomic-write/src/` | near-verbatim | KA1: HarnessError to `@agency/error` AgencyError, module tag |
| `packages/agency/atomic-write/test/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/util/atomic-write/tests/` | near-verbatim | KA1: `tests/` to `test/`, imports |
| `packages/agency/storage/src/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/storage/storage/src/` | near-verbatim | KA4: `dsh-storage` to `@agency/storage` |
| `packages/agency/storage/test/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/storage/storage/tests/` | near-verbatim | KA4: the shared backend suite (`contract.ts`) and the registry spec; `tests/` to `test/` |
| `packages/agency/storage-sqlite/src/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/storage/storage-sqlite/src/` | near-verbatim | KB1: package names |
| `packages/agency/storage-sqlite/test/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/storage/storage-sqlite/tests/` | near-verbatim | KB1: package names, `tests/` to `test/`; the mode case asserts nothing, as in the donor |
| `packages/agency/storage-json/src/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/storage/storage-json/src/` | near-verbatim | KB2: package names |
| `packages/agency/storage-json/test/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/storage/storage-json/tests/` | near-verbatim | KB2: package names, `tests/` to `test/` |
| `packages/agency/storage-domain/src/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/storage/storage-domain/src/` | near-verbatim | KB7: package names |
| `packages/agency/storage-domain/test/**` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/storage/storage-domain/tests/` | near-verbatim | KB7: package names, `tests/` to `test/` (with `helpers/memory-backend.ts`) |
| `packages/agency/paths/src/index.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/util/home-paths/src/index.ts` | port | KA2: XDG directories under `agency`, `AGENCY_HOME` override; no path under any `.agency` |
| `packages/agency/paths/test/paths.spec.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/util/home-paths/tests/home-paths.spec.ts` | port | KA2 |
| `packages/agency/agencies/src/discover.ts` | `mecattaf/dotfiles` | `15b1b4d6` | `pkgs/scheduled/src/lib/discover.mjs` | port | KA3: the heartbeat's walk, agencies only; never reads inside a `.agency` |
| `packages/agency/agencies/src/ids.ts` | `mecattaf/dotfiles` | `15b1b4d6` | `pkgs/scheduled/src/lib/ids.mjs` | port | KA3: `agencyId` only, scheduled-item helpers dropped |
| `packages/agency/agencies/test/discover.spec.ts` | `mecattaf/dotfiles` | `15b1b4d6` | `pkgs/scheduled/test/discover.test.mjs` | port | KA3: scheduled-item cases dropped |
| `packages/agency/cmdline/src/index.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/boot/cmdline/src/index.ts` | port | KA6: CmdlineArgs, AppExit, AppReady, provideCmdline, AppStdin; no commander |
| `packages/agency/cmdline/test/cmdline.spec.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/boot/cmdline/tests/cmdline.spec.ts` | port | KA6: commander and loader cases replaced |
| `packages/agency/inventory/src/read.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/host/plugin-inventory/src/index.ts` | port | KB5: the state words and `readPluginInventory`, over Cordis 4.1.0 entries |
| `packages/agency/inventory/src/index.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/host/plugin-inventory/src/index.ts` | concept | KB5: the plugin around the reader, as a function plugin with the `tree` command; no code taken |
| `packages/agency/commands/src/registry.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/interaction/commands/src/index.ts` | concept | KA5: a definition, a frozen descriptor without the handler, `register` returning its disposer; flat table, no scoped layers or sessions |
| `packages/agency/scaffold/src/templates.ts` | `deepseek-ai/deepseek-harness` | `4b399c3` | `docs/cookbook/adding-a-package.md` | concept | KA8: the package skeleton and naming, in this repository's house style |
| `packages/hc-client/src/launch-env.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-env.ts` | port | H09: `launchEnv` and the launch-bound names; `SERVER_ENV` from `transport-spawn.ts` |
| `packages/hc-client/test/launch-env.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-env.test.ts` | port | H09: bun:test to vitest, OVIS_* cases remapped |
| `packages/hc/src/facets/attach.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/attach-session.ts` | port | H10: the open call, input queued before the channel, close with exit code; no xterm, focus-report or cursor code |
| `packages/hc/src/facets/fleet.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/machine-bridge.ts` | port | H07: `listHcMachines` as `machines.list`; `connect` and the read-only server facet added |
| `packages/hc/src/fake-caller.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core.fake.ts` | concept | H13: behaviour notes only (doc versions and conflict, a small terminal table); no code taken |
| `packages/agency/README.md` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/account/deepseek-account/README.md` | concept | KC3: the package-reference front matter form only |
| `packages/hc/README.md` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/account/deepseek-account/README.md` | concept | H18: the package-reference front matter form only |
| `packages/hc-client/README.md` | `deepseek-ai/deepseek-harness` | `4b399c3` | `packages/account/deepseek-account/README.md` | concept | H18: the package-reference front matter form only |
