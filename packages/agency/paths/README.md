# @agency/paths

One agency home and path vocabulary: `expandHomePath`, `displayPath`, `canonicalizeWatchPath` and `agencyPath`.

## Use this package

- `expandHomePath('~/x')` expands `~`, `~/` and `~\` against the operating-system home; anything else is returned as it was. `@factory-floor/boot` uses it for the bundle paths of `agency plugin`.
- `canonicalizeWatchPath(path)` resolves the deepest existing ancestor through `realpath` and keeps the missing rest as written; `@agency/agencies` uses it to answer `of(path)` for where a path physically is.
- `agencyPath({ category, home })` joins segments onto a category directory (`config`, `data`, `state` or `cache`) without making it: `<home>/<category>` for an explicit `home`, else `$AGENCY_HOME`, else the category's XDG base with `agency` appended.

## Known Limitations and Deferred Work

- `agencyPath`, `displayPath` and `$AGENCY_HOME` have no consumer yet, and the floor's home is `$AGENCY_FLOOR_HOME` (`@agency/rpc`'s `ENV`). Joining the two homes is a decision of its own.
