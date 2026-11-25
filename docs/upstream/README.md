# Upstream docs (superagent)

The ten files `000-philosophy.md` to `009-workflows.md` in this directory are copied from
`mecattaf/dsh-superagent-prototype` at `27e244b` (tag `floor-v2.7`), `docs/`, MIT, Copyright (c) 2026 DeepSeek
Harness Team. Each is byte for byte the donor file with one added first line, its lineage header; nothing else
changed. `LINEAGE.md` has one `verbatim` row per file.

They describe the superagent, the floor's predecessor, and are kept as reference for the domain the floor lifted.
Where they disagree with this repository, the code here and `docs/conventions.md` win. The main differences:

| Then (superagent) | Now (factory-floor) |
|---|---|
| a DSH plugin bundle run by dshd | the `agency` CLI, a Cordis profile served by `agency serve` |
| dshd units, one headless message each | hc terminals ("workers") that run native agent TUIs |
| a unit ends when its process exits | a worker ends its Ticket with `agency report` |
| the dshd executor | `HcExecutor` on the `HcPort` |
| station (a dshd instance) | worker; "station" now means a fleet device only |
| DSH Sessions | none: the floor has no in-process model loop |
| `superagent.*` labels | `floor.*` labels on hc terminals |
| schema 11 in `orchestrator.sqlite` | a fresh store, marker `floor-1`, under `~/.agency/state/master/factory-floor/`; no import or migration |
| an Eval per workflow node | workflow nodes admitted without an Eval |
| a per-pair worker cap | CONWIP caps on the floor, recipe and namespace axes, from config |
