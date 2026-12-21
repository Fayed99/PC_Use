# 🌐 Choose how to connect

If your assistant runs on this computer, choose **Local app & advanced options**. A local key keeps the connection on your computer.

For a web assistant, **Temporary connection** lets PC Use start and stop a Cloudflare Quick Tunnel. For more control, go to **Server setup → External connection**. You start and stop the service you choose.

**Recommended for remote access** — Use [Tailscale Funnel in background mode](https://tailscale.com/docs/reference/tailscale-cli/funnel#effects-of-rebooting-and-restarting) without buying a domain, or [run a named Cloudflare tunnel as a service](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/as-a-service/) on your own domain. Both provide a stable address. Keep the PC awake with PC Use running on the configured port.

**Using your own infrastructure?** [Run the built-in relay server](relay.md) on a trusted host and connect with its private JSON file. For an existing tunnel, choose VPS + Caddy or a custom HTTPS relay. The example VPS command needs an active SSH session. For unattended use, arrange for the connection to restart after interruptions.

| Provider | What you need | When to choose it |
| --- | --- | --- |
| [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) | Tailscale account and Funnel enabled | You want a stable public address under `.ts.net`. |
| [Cloudflare Named Tunnel](stable-url.md) | Domain on Cloudflare and a connector | You want a hostname on your own domain. |
| [VPS + Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy) | VPS, domain, SSH and Caddy | You want to operate the public endpoint yourself. |
| Custom HTTPS relay | An existing reverse proxy or relay with a dedicated hostname | You already have a service that can forward all paths to this device. |
| [ngrok](https://ngrok.com/docs/getting-started/) | Account and ngrok CLI | You want an assigned development domain. Check whether a browser warning interrupts OAuth. |
| [localhost.run](https://localhost.run/docs/) | OpenSSH | You want a quick test without an account and can reconnect when the URL changes. |
| [Pinggy](https://pinggy.io/docs/) | OpenSSH and outbound access to port 443 | You want a short SSH session. Free sessions expire and the URL can change. |

![Provider selection and example Tailscale instructions](connection-providers.png)

## 🔗 Connect a web assistant

1. Pause sharing. Select a connection with read-only access to a test folder.
2. Pick a provider and follow its guide. Copy commands from the running app so the port matches your server. Keep account tokens and SSH credentials private.
3. Save the public HTTPS address, such as `https://mcp.example.com`. PC Use keeps one external address at a time. Choosing another card only previews its instructions. Saving a different address expires existing sign-ins.
4. Click **Check link**. PC Use checks the MCP authentication challenge and both OAuth discovery documents. If it fails, check for a stopped tunnel, a browser warning or an extra login screen.
5. Click **Get pairing code**. Add the full URL ending in `/mcp` to your assistant, choose OAuth and verify the hostname before entering the code. Resume sharing when ready.

If the URL changes, save the new one, check it and pair again. To disconnect, pause sharing and stop the tunnel or relay with its provider. Clearing the saved address does not shut down a separate service.

## 🛡️ Self-hosting notes

For **VPS + Caddy**, run the SSH command on the PC and put the Caddyfile block on the VPS. Substitute your own SSH login and DNS name. Keep the forwarded port bound to VPS loopback and blocked from the internet. Caddy terminates HTTPS and forwards requests over the SSH connection.

For a manually configured **Custom HTTPS relay**, use a dedicated HTTPS hostname on port 443. Forward the entire site to the loopback upstream shown in the app. Preserve the public or upstream Host, Authorization, WWW-Authenticate and X-PC-Use-Instance headers. Path prefixes and extra login pages can break OAuth. [Verify the route](stable-url.md#verify-the-route) before sharing.

Only use a provider you trust with the traffic it handles. PC Use does not provision a hosted relay or manage your external account.

[← Back to README](../README.md)
