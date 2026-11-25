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
| `devswha/ovis` | `741a7f1d` | MIT | 2026 devswha | hc client, core model, approvals, alert policy, cards |
| `deepseek-ai/deepseek-harness` | `4b399c3` | MIT | 2026 DeepSeek | boot, webserver, frontend-static |
| `Norman-else/dsh-claude` | `e78e581` | MIT | 2026 dsh-claude contributors | route discipline (`src/http.ts`) |
| `herdrdev/herdr-core` | `v0.1.22` | Apache-2.0 | herdr-core authors | the hc OpenRPC schema and its conformance tests |
| `herdrdev/herdr-app` | `3e6d564` | Apache-2.0 | herdr-app authors | the hc event reducer only |
| `mvschwarz/openrig` | `0c9c28241` | Apache-2.0 | 2026 Mike Schwarz | concepts only, no code |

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
| `packages/chat/model/src/protocol.ts` | `devswha/ovis` | `741a7f1d` | `shared/protocol.ts` | near-verbatim | C0: the conversation card types only; task_result and goal_wait dropped, `source` widened |
| `packages/workflow/src/backend.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/backend.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/backend.ts` as vendored there + F2: `AgentOpts.recipe` with `pair` as alias, `routeRecipe()`, the attempt doc line (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/cli.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/cli.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/cli.ts` as vendored there |
| `packages/workflow/src/index.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/index.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/index.ts` as vendored there |
| `packages/workflow/src/interpreter.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/interpreter.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/interpreter.ts` as vendored there + F2: no `tokens` when unmeasured, `resumed` line on resume, the `maxAttempts` doc line (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/journal.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/journal.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/journal.ts` as vendored there + F2: the `resumed` line type (decoded, a run boundary in `splitRuns`) (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/jsonschema.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/jsonschema.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/jsonschema.ts` as vendored there + F2: the validator cache is an LRU (`LruMap`, `VALIDATOR_CACHE_CAP`) (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/key.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/key.ts` | near-verbatim | Substrate `6e6a722` `packages/interpreter/src/key.ts` as vendored there + F2: `recipe` in `ROUTE_OPTS` (`packages/workflow/VENDORED.md`) |
| `packages/workflow/src/meta.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/meta.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/meta.ts` as vendored there |
| `packages/workflow/src/replay.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/replay.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/replay.ts` as vendored there |
| `packages/workflow/src/sandbox.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/workflow/sandbox.ts` | verbatim | Substrate `6e6a722` `packages/interpreter/src/sandbox.ts` as vendored there |
| `packages/workflow/test/edges.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/edges.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/fidelity.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/fidelity.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/helpers.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/helpers.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/meta.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/meta.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/reverify-2026-09-24.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/reverify-2026-09-24.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/` |
| `packages/workflow/test/semantics.spec.ts` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `tests/workflow/semantics.spec.ts` | near-verbatim | import paths `../../src/workflow/` to `../src/`; a fully cached resume journals one `resumed` line |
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
| `packages/hc-client/src/core-model.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-model.ts` | port | trimmed: no layout doc, no OpenCode session, no Letta title |
| `packages/hc-client/src/status.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/snapshot.ts` | port | the pure status helpers only |
| `packages/hc-client/src/keys.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/snapshot.ts` | near-verbatim | the key helpers only |
| `packages/hc-client/src/attention.ts` | `devswha/ovis` | `741a7f1d` | `shared/attention.ts` | port | status words, roll-up, `herdr.seen`, `nestRows` |
| `packages/hc-client/src/agent-identity.ts` | `devswha/ovis` | `741a7f1d` | `server/agent-identity.ts` | port | Linux only, a short binary table instead of the agent catalog |
| `packages/hc-client/src/foreground-job.ts` | `devswha/ovis` | `741a7f1d` | `server/foreground-job.ts` | near-verbatim | Linux `/proc` only |
| `packages/hc-client/src/testing.ts` | `devswha/ovis` | `741a7f1d` | `scripts/test-hc.ts` | port | node spawn; `assertPrivateRuntime`, `startTestCore`, `testHcBin` added |
| `packages/hc-client/test/connection.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/connection.test.ts` | port | vitest; S1 §12 probe cases as specs |
| `packages/hc-client/test/events.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/event-stream.test.ts` | near-verbatim | vitest |
| `packages/hc-client/test/core-model.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/core-model.test.ts` | near-verbatim | vitest |
| `packages/hc-client/test/event-lines.spec.ts` | `herdrdev/herdr-app` | `3e6d564` | `src/hc.rs` | port | the Rust reducer tests in vitest |
| `packages/hc-client/test/live.rt.spec.ts` | `devswha/ovis` | `741a7f1d` | `server/herdr-core/live.test.ts` | port | against a private 0.1.22 core under runtime-test; adapter and layout cases left out |
| `packages/hc-client/src/hc-api.generated.ts` (Ovis copy) | `devswha/ovis` | `741a7f1d` | `server/herdr-core/hc-api.generated.ts` | dropped | generated from hc 0.1.18; regenerated from 0.1.22 instead |
| `packages/hc-client` (Herdr v1 emulator) | `devswha/ovis` | `741a7f1d` | `server/herdr-core/adapter.ts` | dropped | the floor speaks hc directly (Tom: no Herdr v1 emulation) |
| `packages/hc-client` (layout) | `devswha/ovis` | `741a7f1d` | `server/herdr-core/layout-ops.ts` | dropped | layout belongs to Imagine and Domicile; with `layout-doc.ts`, `pin-label.ts`, `seen-label.ts` |
| `packages/hc-client` (browser attach) | `devswha/ovis` | `741a7f1d` | `server/herdr-core/attach-session.ts` | dropped | xterm.js concerns; kitty runs `herdr-core attach` |
| `packages/core/src/**` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `src/core/**` | verbatim | the 15 core files; only the header line added (F1) |
| `packages/core/LICENSE` | `mecattaf/dsh-superagent-prototype` | `27e244b` | `LICENSE` | verbatim | the donor's MIT notice beside the verbatim core (F1) |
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
