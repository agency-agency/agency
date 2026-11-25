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
| `packages/chat/model/src/protocol.ts` | `devswha/ovis` | `741a7f1d` | `shared/protocol.ts` | near-verbatim | C0: the conversation card types only; task_result and goal_wait dropped, `source` widened |
