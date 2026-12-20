# Keep the same MCP URL with Cloudflare

Use a **named Cloudflare Tunnel** and a hostname on a domain you control. A random `trycloudflare.com` Quick Tunnel address cannot be reserved. No static home IP or router port forwarding is required.

## Handoff to an AI chat or agent

You can copy a tailored prompt directly from **Server setup → External connection → Cloudflare Named Tunnel** (or from any connection-error dialog). It works in both ordinary AI chat and agents with local terminal tools, and includes no secrets, identifiers, file paths, hostnames, or raw errors:

> Help me configure a permanent MCP URL for the PC Use desktop app using a remotely managed Cloudflare Named Tunnel on a domain I control. Ask for my operating system and confirm my domain is active in Cloudflare DNS first. If you are in ordinary chat, guide me one step at a time without assuming you can see my PC; if you have local tools, check safely before suggesting changes. Never ask for passwords, local keys, pairing codes, tunnel tokens, or private files. I will run connector install commands, choose permissions (starting with a test folder and Read only), complete OAuth, and resume sharing myself.

**First check:** Confirm your domain is active in Cloudflare DNS before starting. Do not buy a domain, change nameservers, or replace existing DNS records without explicit approval. Pick an unused subdomain and replace `mcp.example.com` throughout this guide.

Open PC Use and check **Connections** to confirm the intended connection uses a selected folder with **Read only** permissions (do not enable **Whole computer** for initial setup). Before configuring DNS, you can verify the local loopback address shown in **Server setup** (default `http://127.0.0.1:47663`):

```sh
curl -i --max-time 10 http://127.0.0.1:47663/mcp
```

The expected local response is **401** because no bearer token was supplied. If the connection is refused, check that PC Use is running and no other program is using that port. Before installing a new `cloudflared` service, check whether `cloudflared` is already installed or running on your operating system (for example, `command -v cloudflared` and `systemctl is-active cloudflared` on Linux with systemd, or checking Services on Windows / `launchctl` on macOS) so you do not overwrite a tunnel used by another project.

## One-time setup

1. Add your domain to Cloudflare and make sure it is active. Choose a dedicated, unused subdomain such as `mcp.example.com`.
2. Open [Cloudflare Tunnels](https://dash.cloudflare.com/?to=/:account/tunnels) (or **Networking → Tunnels**) and create or select a Cloudflared tunnel (for example, `pc-use`).
3. In **Install and run a connector**, select your operating system and CPU architecture. Install `cloudflared` through your OS package manager or official installer if needed, then run the dashboard's connector installation command privately on your computer. The command contains a tunnel token: never paste it into chat, documentation, screenshots, or Git. Wait for the dashboard to show **Healthy**. This connector runs separately from PC Use's built-in temporary tunnel.
4. Open the tunnel's **Routes → Add route → Published application**. Set the hostname to your chosen subdomain (for example, `mcp.example.com`), leave the **Path** blank, choose **HTTP**, and set the service address to the loopback host and port shown in PC Use **Server setup** (default `127.0.0.1:47663`, without `/mcp`). Save the route.
5. In PC Use, open **Server setup → External connection → Cloudflare Named Tunnel**. Enter your HTTPS origin (for example, `https://mcp.example.com`) and click **Save address**. Changing the address pauses sharing and expires existing local and permanent sign-ins.
6. Click **Check link** to [verify the route](#verify-the-route) without credentials while sharing is paused.
7. Select your connection and assistant (**ChatGPT**, **Gemini**, or **Claude**) in **Server setup**, click **Get pairing code** to generate a five-minute single-use pairing code, then open [ChatGPT Plugins](https://chatgpt.com/plugins), [Gemini Connected Apps](https://gemini.google.com/apps), or [Claude Connectors](https://claude.ai/customize/connectors). Paste your full `https://<your-hostname>/mcp` URL and choose **OAuth**. Verify the browser hostname and callback before entering the code on the PC Use pairing page, then click **Resume sharing** when ready.

Replace `mcp.example.com` everywhere with your own hostname. Selecting **Temporary connection → Start temporary setup** creates a separate temporary URL even if a permanent address is saved.

| Where | Example |
| --- | --- |
| Cloudflare service | `http://127.0.0.1:47663` |
| PC Use public origin | `https://mcp.example.com` |
| Assistant's MCP URL | `https://mcp.example.com/mcp` |

## Verify the route

From another network, without a token:

```sh
curl -i https://mcp.example.com/mcp
curl -i https://mcp.example.com/.well-known/oauth-protected-resource/mcp
curl -i https://mcp.example.com/.well-known/oauth-authorization-server
```

Expect **401** with a `resource_metadata` challenge on `/mcp` and **200** with JSON on both discovery paths. All public URLs should use your hostname. An HTML login page, challenge or redirect can prevent automatic discovery.

Forward the whole hostname, including `/.well-known/*`, `/register`, `/authorize`, `/pair`, `/token`, `/revoke` and `/mcp`. Preserve `Host`, `Origin`, `Authorization` and response headers. Avoid caching and logging credentials or request bodies. The proxy operator can see traffic.

| Symptom | Check |
| --- | --- |
| Hostname does not resolve | Check the published application hostname, active DNS zone and DNS propagation. |
| Cloudflare error 1033 | Confirm the named tunnel has a healthy connector running on this PC. |
| HTTP 502 | Confirm PC Use is open and the tunnel service points to **HTTP** `127.0.0.1:47663`, without `/mcp`. |
| HTTP 403 or old `trycloudflare.com` URL in metadata | Check that the PC Use origin exactly matches the HTTPS hostname, then save and restart. |
| OAuth discovery returns HTML | Check redirects, login pages and proxy rules. Keep PC Use OAuth enabled. |
| Sharing paused | Authentication can succeed before file access is enabled. Only the owner should resume sharing. |

## After a restart

Keep the named tunnel running and open PC Use. The hostname stays the same, but access tokens, refresh tokens and pairing codes expire when PC Use exits. You may need to reauthorize or re-register the client. Check the folder permissions and resume sharing.

**Acceptance test:** With the owner's agreement, quit and reopen PC Use and repeat the three public checks against the same hostname. Do not click **Start temporary setup**. If the owner wants a file-access test, have them resume sharing and ask the assistant to “Call `workspaces` and list only the available workspace names.” Confirm the intended folder is the only result, then pause again. There is no need to read personal files.

**Report back:** Give the final MCP URL, tunnel health and startup status, discovery HTTP results, whether the URL survived restart, and which provider was actually tested. Distinguish checks that passed from steps still awaiting the owner. Include no credentials.

## Rollback

To remove public access, pause sharing, stop the external connector or remove the published route in Cloudflare, then clear the custom address in PC Use. **Stop web link** only manages the built-in Quick Tunnel.

[Cloudflare dashboard guide](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/) · [Back to README](../README.md)
