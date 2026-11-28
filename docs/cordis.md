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
- Seen alongside, for reference (27 Nov 2026): DSH `deepseek-ai/deepseek-harness@4b399c3` vendors Cordis
  `4.2.0-alpha.1` under `vendor/cordis`.

## Local patches

Cordis is never patched in `node_modules` or the nix store: a change goes through a profile's `cordis.patch.yml` layer,
a plugin of ours, or the upstream project. A patch that cannot be avoided gets a row here, in the shape of DSH's
`vendor/README.md`: a stable id that is never reused, the date, what it changes and why, and the release that retires
it. A row goes when its patch does.

| Id | Date | What and why | Retire when |
|---|---|---|---|
| (none) | | | |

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
5. Record what was seen and what was done: a commit that names the versions it moved from and to, and updates "Where it
   stands" above, the DSH commit seen alongside included.

If `latest` has not moved, there is nothing to do.

## How a lift from DSH is proven

DSH's head runs an alpha, so a file that works there may not work here. A file lifted from DSH is proven by two things,
both run in this repository:

- it **typechecks** against the pinned stable Cordis (`./check` runs one typecheck over the whole workspace), and
- its **specs pass** here, with the donor's own specs carried over where they exist.

Reading the source, or seeing it run in DSH, proves nothing. Each lift is one commit, with a `LINEAGE.md` row and a
header in the file (see [`conventions.md`](conventions.md#lineage)).

## The known break waiting in 4.2

`packages/boot/src/profile.ts` imports `entryListSchema` from the Include plugin and parses YAML with `js-yaml`. The
Include that DSH vendors with `4.2.0-alpha.1` has no `entryListSchema`, parses with the `yaml` package and exports
`parseEntryYaml`. If the stable 4.2 keeps that, boot does not load on it until its profile reader is ported. Also
re-check one 4.1.0 fact on the move: a Service has no `this.config`, so a service takes its config as the second
constructor argument. This is a note for the day of the bump, not work to do now.

## Where the lineage is recorded

- `LINEAGE.md`: the pins table and one row per lifted file or concept, with its mode.
- The first lines of each lifted file: its donor, pin and licence.
- [`donors/pins.md`](donors/pins.md): what each pin supplies.
- `NOTICE` and `licenses/`: the donors' licences.
- `scripts/lineage-check`: part of `./check`; it fails when a header has no row, a row has no file, or a pin is missing.
