# @agency-agency/inventory

Donors: the prototype's `packages/agency/inventory`, DSH's `readPluginInventory` and app-boot's `importFailure` (`841f76d3`). See `src/index.ts`.

`agency tree`: one row per plugin entry of the running core's Loader, with `entryId`, `moduleName`, `enabled`, `fiberPhase` and `diagnostic`.

- The rows come from DSH's `readPluginInventory`. A fiber that failed keeps `failed` and its message.
- An enabled entry with no live fiber failed to import: the module is imported once more (Node answers from its cache) and the row shows `failed to import` with that error's message.
- The core keeps running; a switched-off entry is not imported.
- A row whose `disabled` expression throws when it is read makes the whole `tree` fail with that error: DSH's `readPluginInventory` reads `disabled` for every row and does not catch it (app-boot's own startup report catches it per row as `disabled expression failed`).
