# @agency-agency/plugin-commands

The plugin verbs of the agency command, registered on the command table of a running core by a plugin that injects `commands` and `pluginManager` (the verbs leave the table while the plugin manager is switched off).

Donor: DSH's `plugin_manager` tool (action and parameter names) and the plugin manager's own methods, at `841f76d3`. See the first lines of `src/index.ts`.

| Command | Calls |
|---|---|
| `list_plugins`, `list_bundles` | `listPlugins()`, `listBundles()` |
| `set_plugin <target> --enabled/--no-enabled` | `setPluginEnabled(id, enabled)` |
| `set_bundle <target> --enabled/--no-enabled` | `setBundleEnabled(name, enabled)` |
| `install_bundle <target> [--enabled/--no-enabled] [--registry] [--approvedBuilds] [--expected '{"name":..,"version":..}']` | `installBundle(spec, options)` |
| `remove_bundle <target>` | `removeBundle(name)` |
| `update_bundle <target> [--version] [--registry] [--spec] [--approvedBuilds]` | `listVersions(name)` then `updateBundle(name, version, options)` |
| `inspect <target> [--registry]` | `inspect(spec, options, signal)` |
| `settings.update <ns> --patch '{...}'` | `configEditor.editRow(entry, current => ({ ...current, ...patch }))` |
