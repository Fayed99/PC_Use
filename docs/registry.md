# Find an MCP server

Open **Connections → MCP servers → Browse registry**. Opening the dialog reads the local catalog. You can browse while sharing is paused.

1. Choose **Search / Refresh** with a blank name to load the first page from the [official MCP Registry](https://modelcontextprotocol.io/registry/about). Or enter 3–80 characters to search online by server name.
2. Use **Load more** for another page of up to 30 listings. Browsing stops after ten pages. Narrow the search to see other matches.
3. Filter the loaded listings by name, title, description or transport without sending another request. For example, type “calendar” in the local filter to find calendar tools among the loaded descriptions.
4. Expand a listing to inspect its publisher namespace, version, repository when available, and connection options.

## What the labels mean

| Label | What to check |
| --- | --- |
| compatible | The advertised HTTPS Streamable HTTP address fits PC Use’s format checks. Verify the operator and authentication requirements yourself. |
| needs_setup | Review the local package and its installation requirements, or configure a bearer token for a remote service. |
| unsupported | The declared address, headers or transport cannot be used directly. Legacy SSE is one example. |

Listings contain publisher-supplied text. A compatible label does not establish identity, safety or availability. Browsing never visits the listed addresses, installs packages, runs commands, connects a server or grants tools. Review the publisher’s documentation independently before [adding a server](mcp-servers.md). Local programs run with your operating system account’s privileges.

## Privacy and offline use

**Search / Refresh** and **Load more** contact the registry. The registry receives the online search term, so keep credentials and private details out of it. PC Use blocks [recognized credential patterns](credential-protection.md) before sending a search. PC Use keeps only the most recent named search in memory. The unfiltered catalog is saved separately as `mcp-registry-cache.json` under the app’s user data directory. Refreshing with a blank name replaces the saved pages.

PC Use flags older data after an hour. If a request fails, previous results for the same search or catalog remain available when possible. There is no automatic background sync.

Developers can run `node --test test/registry-live.cjs` to check public metadata, pagination, offline reload and a sample name search. The regular test suite uses fixtures.
