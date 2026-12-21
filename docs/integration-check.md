# Check an integration before connecting

For an Agent Skill, use the [SKILL.md checker](skills.md) under **Plugin catalog**.

Open **Connections → MCP servers → Check JSON file**. Pick a local UTF-8 `.json` file up to 256 KiB. You can check a file while sharing is paused. Try the [Project Notes example](../examples/plugins/project_notes.json) to see a compatible plugin.

The check runs offline. It does not launch a program, install packages, contact an endpoint, approve tools or save the selected integration. It reports entries by position and omits the file's commands, URLs, credentials and descriptions. Keep the original private.

## Read the report

| Status | Meaning |
| --- | --- |
| `compatible` | The structure fits the supported format. Review the publisher, permissions and behavior separately. |
| `needs_setup` | Follow the entry's instructions, such as supplying an absolute path or converting a server definition. |
| `partial` | Entries have different statuses. Review each numbered row. |
| `unsupported` | This format or feature cannot be used as supplied. |

The checker cannot verify an executable is installed, check DNS, authenticate a server or prove an integration is safe. It does not certify results, enforce all upstream schema constraints or detect malicious behavior. A local server runs under your OS account when you deliberately connect it.

## Supported inputs

- **PC Use plugin** — a read-only manifest accepted by the [plugin SDK](plugins.md), up to 32 KiB. Use **Plugin catalog** to review it for installation.
- **PC Use server** — one [local STDIO or remote HTTPS configuration](mcp-servers.md). Use **Add MCP server** only after reviewing the executable or endpoint.
- **External MCP server map** — a standalone `mcpServers` object with up to 64 entries. The checker explains conversion requirements. It does not import entries or expand variables.
- **MCP tool list** — a `tools/list` result object with up to 64 definitions. It checks tool names and flat primitive input fields. Nested objects and arrays need a separate adapter. Only text results can be returned.

For example, this file has two entries. The first needs manual conversion to the PC Use server format. The second uses an unsupported legacy transport.

```json
{
  "mcpServers": {
    "docs": { "type": "http", "url": "https://docs.example.org/mcp" },
    "legacy": { "type": "sse", "url": "https://legacy.example.org/sse" }
  }
}
```

A corresponding PC Use configuration for the first entry would be `{"id":"docs","type":"https","url":"https://docs.example.org/mcp"}`. These are placeholder addresses.

## Command line

From a source checkout with dependencies installed, run the following command.

```sh
npm run integration:check -- examples/plugins/project_notes.json
```

Use `node integration-check.cjs FILE.json` for JSON output without npm's banner. Exit code 0 means compatible, 2 means the report needs attention and 1 means the CLI could not read the file or arguments.
