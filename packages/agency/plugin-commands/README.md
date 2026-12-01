# @agency-agency/plugin-commands

The plugin verbs of the agency command, registered on the command table of a running core by a plugin that injects `commands` and `pluginManager` (the verbs leave the table while the plugin manager is switched off).

Donor: DSH's `plugin_manager` tool (action and parameter names), the plugin manager's own methods, its plugin page's update flow, and the `settings` service's `update`, at `841f76d3`. See the first lines of `src/index.ts`.

| Command | Calls |
|---|---|
| `list_plugins`, `list_bundles` | `listPlugins()`, `listBundles()` |
| `set_plugin <entry id> --enabled/--no-enabled` (the entry id `tree` prints, such as `include:store-verbs`) | `setPluginEnabled(id, enabled)` |
| `set_bundle <package name> --enabled/--no-enabled` (the name `list_bundles` prints) | `setBundleEnabled(name, enabled)` |
| `install_bundle <target> [--enabled/--no-enabled] [--registry] [--approvedBuilds] [--expected '{"name":..,"version":..}']` | `installBundle(spec, options)`; for an absolute folder, then `configEditor.edit` adds the folder to the hot reload row's `root` |
| `remove_bundle <target>` | `removeBundle(name)`; for a bundle installed from a folder, then `configEditor.edit` takes the folder out of `root` and the link under the profile's `node_modules` is removed |
| `update_bundle <target> [--version] [--registry] [--spec] [--approvedBuilds]` | `listVersions(name)` then `updateBundle(name, version, options)` |
| `settings.update <ns> --patch '{...}'` | `settings.update(ns, patch)` (DSH's `settings` service, read with `get`) |
