# @agency/paths

One agency home and path vocabulary: `expandHomePath`, `displayPath`, `canonicalizeWatchPath` and `agencyPath`.

## Use this package

- `expandHomePath('~/x')` expands `~`, `~/` and `~\` against the operating-system home; anything else is returned as it was. `@factory-floor/boot` uses it for the bundle paths of `agency plugin`.
- `agencyPath({ category, home })` joins segments onto a category directory (`config`, `data`, `state` or `cache`) without making it: `<home>/<category>` for an explicit `home`, else `$AGENCY_HOME`, else the category's XDG base with `agency` appended.

## Known Limitations and Deferred Work

- Nothing but `expandHomePath` has a consumer yet: `agencyPath` and `$AGENCY_HOME` are read by no plugin, and the floor's home is `$AGENCY_FLOOR_HOME` (`@agency/rpc`'s `ENV`). Joining the two homes is a decision of its own.
