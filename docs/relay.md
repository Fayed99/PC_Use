# Run your own PC Use relay

Use this setup for a stable MCP address without opening an inbound port on your desktop. You need a server you control, a dedicated public HTTPS hostname on port 443, Node.js 24 or newer and a reverse proxy with WebSocket support. Each relay process serves one desktop. This feature does not provision hosting or a domain.

**Trust the entire route.** The reverse proxy terminates TLS. The proxy and relay can read or modify pairing codes, bearer tokens, file contents and tool requests. Use a dedicated host and account you trust. Keep request bodies, headers, query strings and private files out of logs. Restrict access to the server, proxy configuration and backups.

## 1. Prepare the server

From a PC Use source checkout on the server, install production dependencies and generate a new private file outside the checkout and web root. Replace the example hostname and path. This example uses a POSIX shell.

```sh
npm ci --omit=dev --ignore-scripts
node relay-cli.cjs init https://mcp.example.com "$HOME/pc-use-relay.json"
node relay-cli.cjs serve "$HOME/pc-use-relay.json" 8787
```

On Windows use a private directory under your account and pass its full path in quotes. Limit the file's permissions to the account running the relay. The CLI creates a new file and refuses to overwrite it. On POSIX systems the file must have no group or other permissions. The JSON contains a reusable desktop credential. Never share it with an assistant or put it in source control.

Keep the process running under an unprivileged account. It listens on `127.0.0.1` only. A process supervisor can restart it using the same private file. The desktop retries dropped connections while the app is open.

## 2. Publish the HTTPS hostname

Point the hostname at the server. Configure the reverse proxy on the same host to send all paths to the loopback listener and preserve the public Host, Authorization, Origin, WebSocket upgrade and OAuth response headers. For example, a Caddy site block for the port above is

```caddyfile
mcp.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

Keep the relay listener private. Avoid redirects, login pages, caching or bot challenges on this hostname. Allow long-lived WebSockets on `/_pcuse/connect` and set the proxy's response timeout above 150 seconds. Before the desktop connects, an unauthenticated GET to `https://mcp.example.com/mcp` should return HTTP 503.

## 3. Connect and pair

1. Transfer the private JSON securely. Open **Server setup → External connection → Custom HTTPS relay → Connect self-hosted relay**. Paste the JSON into the masked field, check the displayed hostname and connect. Clear the clipboard and any clipboard history containing the file.
2. Connecting pauses sharing and resets local and permanent sign-ins. Wait for **online**, then choose **Check link**. PC Use checks the instance marker and OAuth discovery documents before releasing a pairing code.
3. Select a saved connection with limited folder permissions and choose **Get pairing code**. Give the assistant only the public URL ending in `/mcp`. Choose OAuth, verify the hostname and callback and enter the five-minute single-use code on the pairing page.
4. Resume sharing when ready. Test a read-only request first.

The desktop stores the public address. The relay token stays in memory for this session. **Disconnect relay**, pausing again, emergency stop and exiting the app drop the connection. Reconnect with the private file after stopping. Revoking one assistant removes its permissions separately. To rotate a compromised token, stop the relay, generate a fresh file, restart with it, reconnect and review all saved connections.

## Troubleshooting and limits

- **Reconnecting** means the desktop is retrying. Check DNS, TLS, the proxy upgrade path and the server process. The connector rejects private or mixed public/private DNS addresses and follows no redirects.
- **Rejected** means the relay refused the handshake. Check the credential, hostname and whether another desktop is already connected.
- **401** on an unauthenticated MCP request is expected while connected. **503** indicates no desktop, **429** a busy relay and **502/504** a disrupted or timed-out request. Check Activity before retrying a change. A dispatched action can finish even if the response is lost.
- The relay buffers up to eight concurrent requests and 8 MiB per request or response, including JSON and any encoded file data. It supports PC Use MCP, OAuth, pairing, icons and signed workflow hooks. It does not forward arbitrary ports or provide live streaming.
