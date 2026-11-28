# Donor pins

agency lifts, ports or re-expresses work from the projects below. Each pin is exact: a file carries
its donor's pin in its lineage header, and `LINEAGE.md` holds the pins table and one row per lifted file or
concept. Taking a newer donor revision is a new pin and new rows, never a silent refresh. OpenRig gives concepts
only, and no code. herdr-app gives only the hc event reducer. The licence notices are in `NOTICE`; the Apache-2.0
text is `licenses/Apache-2.0.txt`.

## mecattaf/dsh-superagent-prototype @ 27e244b

- MIT, Copyright (c) 2026 DeepSeek Harness Team. Tag `floor-v2.7`.
- The domain the floor keeps: `packages/core` (Engine, Evals, Tickets, Assignments, Intake, Replies, ports,
  reasons) copied byte for byte; `packages/store` (store, effects, kv, lock, paths) lifted with a fresh schema
  `floor-1`; `packages/floor` (policy, settings, outbox, cards, views, prompts, sources, the executor's pure
  helpers) lifted with re-pointed imports; the vendored workflow interpreter in `packages/workflow`.
- The dshd executor is the skeleton of `HcExecutor`; `unitName` became `workerName`.
- The ten design docs are kept for reference in `docs/upstream/` (see its `README.md`).

## agency-agency/substrate @ 6e6a722

- Same owner as this repository, no separate licence.
- The ultracode workflow interpreter, as dsh-superagent-prototype vendored it (`packages/workflow/VENDORED.md`
  records the fork delta and tonight's changes).
- CONWIP: `conwipVerdict` from `packages/planning/src/heuristics/conwip.ts` was ported to the floor and removed again: no
  number limits how many workers run. The rules R3 and R5 of `apps/floor/src/link/engine.ts` remain as executor behaviour.

## devswha/ovis @ 741a7f1d

- MIT, Copyright (c) 2026 devswha.
- The hc client in `packages/hc-client` (connection, transports, event stream, core model, status, keys, test
  harness), and for the chat track the approval hub, alert policy and card model. Each ripped file names the pin in
  its header.

## deepseek-ai/deepseek-harness @ 4b399c3

- MIT, Copyright (c) 2026 DeepSeek.
- The boot launcher in `packages/boot` (profile layers, required-row audit, fail-loud), ported.
- The `webServer` service and the static fallback in `packages/webserver`, near-verbatim (local `PeerScope`, no
  TLS, a `defaultAuth` config field).
- The plugin conventions restated in `docs/conventions.md`.

## Norman-else/dsh-claude @ e78e581

- MIT, Copyright (c) 2026 dsh-claude contributors.
- Route discipline from `src/http.ts` (`trustedRequest`, `json`, `registerPluginRoute`, stream budgets) for the
  floor's web routes.

## herdrdev/herdr-core @ v0.1.22

- Apache-2.0, herdr-core authors.
- The hc OpenRPC schema (`schema/hc.openrpc.json`), the types generated from it, and conformance specs written
  against a private core.
- Concepts re-expressed in TypeScript: the terminal name rule (`check_name`, `id_shaped`), status and turn
  counting for `FakeHc`, and the OSC 7501 grammar of the Ghostty parser it vendors (for the test kit).

## herdrdev/herdr-app @ 3e6d564

- Apache-2.0, herdr-app authors.
- The hc event reducer only (`src/hc.rs`), ported as the `EventLines` reducer in `packages/hc-client`.

## mvschwarz/openrig @ 0c9c28241

- Apache-2.0, Copyright 2026 Mike Schwarz.
- Concepts only, no code: the closure reasons for ending a Ticket (`packages/floor/src/closure.ts`), the boot
  sweep, rosters and views, and the shape of the command set.

## Anmulzhao/DSH-AGINT @ ed0add8

- MIT, Copyright (c) 2026 anmul.
- Concepts only, no code: the plugin conventions in `docs/conventions.md` ("Rows, patches and retiring"): one plugin
  shape, a service and its commands as two rows, groups that do not isolate, the path rules, retiring a row with a
  trail, no patching of upstream, no counts in prose, machine facts out of the repository.
