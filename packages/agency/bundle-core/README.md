# @agency/bundle-core

The core's rows as one patch layer: the bundle every profile lists first. A profile with only this bundle is a working
program: `agency serve` answers `commands ls`, `agencies ls` and `tree` on its socket.

## Use this package

- `cordis.patch.yml` inserts ten rows, in this order: `logger` and `timer` (the published Cordis plugins, once each),
  `commands`, `commands-socket`, `storage`, `storage-json` (rooted at `agencyHomePath('storages')`), `agencies`,
  `agencies-commands`, `protocols` and `inventory`. Every row resolves from the CLI's installation, and none names a floor package.
- `commands` and `commands-socket` are required (`agency.bundle.required`): when either is absent or fails, `agency
  serve` stops with `start_failed`. The other rows report a failure as a warning.
- A later layer (`@factory-floor/bundle-base`, a profile's own `cordis.patch.yml`) adds rows after these and may
  override a row's keys (its `config`, `disabled`) by its id.

## Known Limitations and Deferred Work

- `storage-json` is loaded but idle: nothing in the default profile opens a storage unit.
- The bundle is its patch file (`src/index.ts` exports nothing); `test/compose.spec.ts` composes it through boot's `loadProfile` and `composeEntries`, and
  `@agency/cli`'s end-to-end spec boots it.
