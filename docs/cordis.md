# Keeping up with Cordis

agency is a Cordis program, so the engine under it matters more than any one library. The rule is short: the repository
follows the latest **stable** release of Cordis, on purpose, and the maintainer moves it by hand about once a week. The
stance is the same as a window manager that tracks the latest Chromium: a deliberate, regular act, not a pin left to
age. Nothing in the repository bumps, schedules or sweeps it.

## Where it stands

- Cordis is `@deepseek-ai/cordis` **4.1.0**, npm `latest`. Its plugins are `cordis-plugin-loader` 1.1.0, `-include`
  1.1.0, `-group` 1.1.0, `-hmr` 1.1.0, `-logger-console` 1.1.0 and `-timer` 1.2.0. Every version is an exact pin in the
  `catalog:` of `pnpm-workspace.yaml`, and packages name it as `"catalog:"`.
- Stable only. A prerelease (`4.2.0-alpha.1` is npm `next` today) is never adopted, however close it looks.
- No local patch of Cordis exists. Cordis is never patched in `node_modules`: a change goes through a profile's
  `cordis.patch.yml` layer or a plugin of ours. If a local patch is ever needed, it is listed here with the date, the
  reason and its retire condition (the release that makes it unnecessary), and nowhere else.

## The weekly look at upstream

1. Read npm `latest` for `@deepseek-ai/cordis` and each plugin of the family in `pnpm-workspace.yaml`
   (`npm view <package> dist-tags`).
2. Read which Cordis DeepSeek Harness (DSH, `deepseek-ai/deepseek-harness`) vendors at its head, under `vendor/cordis`.
   That is for reference: it shows where the engine is going. It is not a version to adopt.
3. Adopt only a stable release. If `latest` is newer than the catalog, change the catalog pins, then run
   `scripts/with-node pnpm install` (the lock file changes: see the nix hash rule in
   [`conventions.md`](conventions.md#nix-and-the-lock-file)).
4. Run `./check`, then `./check-runtime` on a private herdr-core (`runtime-test`). A bump that does not leave both green
   is not taken. Check there is still one physical `@deepseek-ai/cordis` in `node_modules/.pnpm`: two copies mean two
   `Context` classes.
5. Record what was seen and what was done: a commit that names the versions it moved from and to.

If `latest` has not moved, there is nothing to do.

## How a lift from DSH is proven

DSH's head runs an alpha, so a file that works there may not work here. A file lifted from DSH is proven by two things,
both run in this repository:

- it **typechecks** against the pinned stable Cordis (`./check` runs one typecheck over the whole workspace), and
- its **specs pass** here, with the donor's own specs carried over where they exist.

Reading the source, or seeing it run in DSH, proves nothing. Each lift is one commit, with a `LINEAGE.md` row and a
header in the file (see [`conventions.md`](conventions.md#lineage)).

## The known break waiting in 4.2

When 4.2 is released stable, `packages/boot/src/profile.ts` will not load until its profile reader is ported: it imports
`entryListSchema` from the Include plugin and parses YAML with `js-yaml`, and 4.2's Include removed the first and moved
to the `yaml` package with `parseEntryYaml`. Also re-check one 4.1.0 fact on the move: a Service has no `this.config`,
so a service takes its config as the second constructor argument. This is a note for the day of the bump, not work to do
now.

## Where the lineage is recorded

- `LINEAGE.md`: the pins table and one row per lifted file or concept, with its mode.
- The first lines of each lifted file: its donor, pin and licence.
- [`donors/pins.md`](donors/pins.md): what each pin supplies.
- `NOTICE` and `licenses/`: the donors' licences.
- `scripts/lineage-check`: part of `./check`; it fails when a header has no row, a row has no file, or a pin is missing.
