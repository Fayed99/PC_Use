# Read-only plugins

PC Use plugins are local, declarative JSON manifests (at most 32 KiB) that expose named shortcuts over fixed, safe relative paths and existing read-only file operations. Plugins contain no executable code, no URLs, and no shell commands. There is no plugin publishing or remote marketplace.

## Manifest format

See [examples/plugins/project_notes.json](../examples/plugins/project_notes.json) for a complete example.

- `id` and each tool `name`: 1–32 characters, starting with a lowercase ASCII letter followed by lowercase letters, digits or `_`.
- `version`: `"1.0.0"`.
- `name` and `description`: human-readable labels shown to the owner.
- `tools`: non-empty list of `{ name, description, op, args }`.

### Supported read-only operations

| `op` | Allowed `args` |
| --- | --- |
| `browse` | `{ path, offset? }` |
| `read`, `metadata`, `duplicates`, `snapshot` | `{ path }` |
| `search` | `{ path, query, content?, offset? }` |
| `find_files` | `{ path, extension?, minBytes?, maxBytes?, query? }` |
| `semantic_search` | `{ path, query }` |

All `path` values must be fixed, safe relative paths (or `.`). Where `query` is supported, `"$query"` marks a placeholder filled from the MCP caller's optional `query` argument.

## Validate locally

Run the validator from the repository root before importing a plugin.

```sh
node tools/plugin-check.cjs examples/plugins/project_notes.json
```

The checker requires a regular, non-symlink file of at most 32 KiB, validates it through [plugin-sdk.cjs](../src/integrations/plugin-sdk.cjs), prints a summary of its tools, and sanitizes validation errors without printing raw file contents.

## Use the SDK

Use `definePlugin(object)` for an in-memory definition or `parsePluginJSON(text)` for JSON. From the repository root, this example resolves a shortcut without reading the target workspace.

```js
const { readFileSync } = require('node:fs')
const { parsePluginJSON, resolveTool } = require('./src/integrations/plugin-sdk.cjs')
const plugin = parsePluginJSON(readFileSync('examples/plugins/project_notes.json', 'utf8'))
console.log(resolveTool(plugin, 'search_notes', { query: 'installation' }))
```

The result describes a search inside `docs`. Only PC Use can execute it through the connection's workspace checks. The caller can supply up to 256 characters for a query and cannot replace the path.

## Owner import and session grants

1. Import a validated JSON manifest under **Plugins & skills → Plugin catalog**.
2. Enable specific plugins for a saved connection under **Plugins**.
3. Per-connection plugin grants are **session-only**. They clear automatically when sharing is paused or when connection access changes.

## MCP usage

- `plugin_list` (`{ workspace }`): lists plugins and tools enabled for the active connection and workspace.
- `plugin_run` (`{ workspace, plugin, tool, query? }`): resolves the fixed tool definition and runs the underlying read-only operation through the connection's **inherited permissions and approvals**.

## Boundaries

- Plugins never bypass workspace boundaries, folder permissions, `Ask` approvals or pause state.
- Write, delete, archive, browser, desktop and command operations are not available to plugins.
- PC Use does not publish, sync or download plugins from external registries.
