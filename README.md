# PC Use

[![Latest Release](https://img.shields.io/github/v/release/Fayed99/PC_Use?style=flat-square&color=7c4dff)](https://github.com/Fayed99/PC_Use/releases)
[![Checks](https://img.shields.io/github/actions/workflow/status/Fayed99/PC_Use/checks.yml?style=flat-square&label=Checks)](https://github.com/Fayed99/PC_Use/actions)

**About:** Control AI assistant access to local files via [Model Context Protocol (MCP)](https://modelcontextprotocol.io/). PC Use runs a desktop MCP server with per-folder permissions, one-time desktop approvals (including approval-gated terminal commands), OAuth 2.1 pairing, configurable file size limits, and built-in GitHub Release updates for Linux, Windows, and macOS. Sharing starts paused.

[Releases (v0.5.0)](https://github.com/Fayed99/PC_Use/releases) · [ChatGPT Plugins](https://chatgpt.com/plugins) · [Gemini Connected Apps](https://gemini.google.com/apps) · [Claude Connectors](https://claude.ai/customize/connectors) · [Keep a stable URL](docs/stable-url.md)

![PC Use overview showing sharing status, recent activity, and server links](docs/dashboard.png)

[See the connection setup screen](docs/guided-setup.png).

## Install

Choose a package for your platform from [GitHub Releases](https://github.com/Fayed99/PC_Use/releases). If an installer is unavailable, [run PC Use from source](#development).

| Platform | Package | Status |
| --- | --- | --- |
| Linux x64 | AppImage, `.deb`, `.pacman` | Desktop tested on Linux |
| Windows x64 | Setup `.exe` | Cross-built, unsigned, native testing pending |
| macOS Apple Silicon | `.dmg`, `.zip` | Unsigned and not notarized |

### System Requirements & Dependencies

Packaged releases bundle Electron, the Go file helper (`files`), and `cloudflared` — no separate Node.js or Go install is required to run PC Use.

#### End-User Runtime Dependencies

| Platform | Required | Optional |
| --- | --- | --- |
| **Linux (x64)** | Graphical desktop with standard Electron libraries (`gtk3`, `nss`, `libxss`, `alsa-lib`, `libxkbcommon`, `libdrm`, `libxrandr`, `libxcomposite`, `libxdamage`, `libxfixes`, `mesa`, `libxtst`). `.deb` and `.pacman` resolve these automatically; AppImage may require [FUSE 2](https://docs.appimage.org/user-guide/troubleshooting/fuse.html). | `poppler-utils` (`pdftotext`) for higher-fidelity PDF extraction (pure-Go fallback built in); `tailscale` for free permanent Tailscale Funnel URLs |
| **Windows (x64)** | Windows 10 / 11 (64-bit). No extra runtime dependencies required. | `poppler` (`pdftotext` on `PATH`) for complex PDFs; Tailscale for permanent Funnel URLs |
| **macOS (Apple Silicon `arm64`)** | macOS 12+ (Monterey or newer). No extra runtime dependencies required. | `brew install poppler` (`pdftotext`) for complex PDFs; Tailscale for permanent Funnel URLs |

#### Build-from-Source Dependencies

| Platform | Required to Build / Develop |
| --- | --- |
| **Linux** | Node.js `24.11+` or `26`, `npm`, Go `1.25+`, OpenSSL |
| **Windows** | Node.js `24.11+` or `26`, `npm`, Go `1.25+`, Git Bash or PowerShell |
| **macOS** | Node.js `24.11+` or `26`, `npm`, Go `1.25+`, Xcode Command Line Tools (`tar`, `openssl`) |

Keep the app running while using your assistant.

## Connect your first folder

1. Create a test folder with a file called `hello.txt`. In **File access**, name the connection, click **Add folder** and select it.
2. Choose **Read only**. Click **Review access**, check the path and permissions, then **Save connection**.
3. Open **Server setup**, select your connection, and pick **Temporary connection** (**Recommended** — no domain needed; the URL changes when the tunnel restarts). Click **Start temporary setup**. PC Use launches its built-in Cloudflare Quick Tunnel and automatically verifies `/mcp` and OAuth discovery (usually 1–2 minutes). For an address that won't change across restarts, select **Permanent connection** instead — works free with **Tailscale Funnel** (no domain needed) or a **Cloudflare Named Tunnel** (your own domain).
4. Copy the full URL ending in `/mcp`, select your assistant (**ChatGPT**, **Gemini**, **Claude**, or **Other**) in PC Use for provider-specific steps, and click its **Open** button. Paste the full `/mcp` URL and select **OAuth** if prompted.

   | Open settings | Where to add PC Use | Official instructions |
   | --- | --- | --- |
   | [ChatGPT](https://chatgpt.com/plugins) | **+ → Add custom MCP server** | [OpenAI](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) |
   | [Gemini](https://gemini.google.com/apps) | **Custom apps → Add a custom app** | [Google](https://support.google.com/gemini/answer/17209137) |
   | [Claude](https://claude.ai/customize/connectors) | **+ Add → Add custom connector** | [Anthropic](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |

5. On the PC Use pairing page, check the hostname and callback address. Enter the **single-use code** from PC Use within five minutes. Never paste the code in chat.
6. Click **Resume sharing**. This enables requests for all saved connections. Try: *“Use PC Use to list my workspaces, then read hello.txt.”*

The buttons open settings in your default browser. Providers control sign-in, plan eligibility and workspace policies. A successful MCP test does not guarantee access on every account.

## Which address should I use?

| Use case | In PC Use (**Server setup**) | What changes after a restart? |
| --- | --- | --- |
| Try a web assistant without a domain (**Recommended**) | **Temporary connection → Start temporary setup** | A new Quick Tunnel gets a different URL. Update the connector and sign in again. |
| Keep the same web address | **Permanent connection** (Tailscale Funnel, [Cloudflare Named Tunnel](docs/stable-url.md), or HTTPS proxy → save → **Check link** → **Get pairing code**) | The URL stays the same. Sign in again when required. |
| Assistant running on this computer | **Local app & advanced options → Create local key** | The loopback URL stays the same; generate a new key. |

Need help from an AI? Use the **Copy AI help prompt** card shown under your chosen route in **Server setup** — or inside the pairing and connection-error dialogs when something fails. The prompt adapts to your selected route and failure type, works in either an ordinary AI chat or an agent with local tools, and includes no secrets, identifiers, file paths, hostnames, or raw errors. You always choose permissions, sign in, enter pairing codes on your own PC Use page, and approve sharing.

Local clients use Streamable HTTP at the loopback URL shown in **Server setup → Local app & advanced options** (default `http://127.0.0.1:47663/mcp`) with the header `Authorization: Bearer <local-key>`. Local keys expire after one hour or when PC Use closes. A web assistant cannot reach your computer's loopback address directly.

**Stop web link** closes the temporary link managed by PC Use. It does not stop a separately managed tunnel. **Pause sharing** blocks new file requests. **Revoke** removes a connection.

## Permissions and tools

See the [desktop preview guide](docs/feature-preview.md) for terminal sessions, browser and desktop actions, search, archives, schedules, monitoring, undo and headless access.

Each operation can be **Off**, **Ask every time** or **Allow**. Use **Connections → Edit access** to change an existing connection. Adding a folder under Workspaces only saves it in the folder list. Switching a whole-computer connection to **Selected folders** withdraws volume access immediately.

| MCP tools | Behavior |
| --- | --- |
| `workspaces` | List the connection's enabled folders and permissions. |
| `browse`, `search` | Return up to 100 entries per page. Searching file contents also requires Read. |
| `read`, `version` | Read UTF-8 text up to 1 MiB or request a version for a permitted change. |
| `read_image` | Retrieve PNG, JPEG, WebP, GIF, BMP, AVIF, ICO, or SVG images up to 10 MiB as native MCP image content. |
| `read_binary` | Retrieve raw binary file bytes as base64 (up to 4 MiB per chunk, with `offset`/`length` pagination). |
| `extract_document` | Extract readable text from PDF, DOCX, ODT, XLSX, PPTX, HTML, RTF, and text documents up to 20 MiB. |
| `create`, `write`, `modify` | Create without overwriting, replace a file, or replace one unique passage. Changes to existing files require a current version. |
| `copy_file`, `move_file`, `rename_file` | Copy or move files (same or cross-workspace, up to 50 MiB) or rename files and folders in place without overwriting. |
| `delete` | Move a supported text file to Trash using its current version. |
| `execute_command` | Execute a terminal command inside a workspace folder. Always requires desktop approval (cannot be set to auto-allow). |
| `approval_result` | Retrieve the outcome of a request after the owner approves or denies it. Pending requests expire after two minutes. |

Review requests in **Approvals** and recent outcomes in **Activity**. For a first edit, set **Modify** to **Ask every time**, review the proposed change, and approve it once. If the file changes before approval, read it again before retrying.

## Troubleshooting

- **Sharing paused:** authentication can succeed while paused. Click **Resume sharing** after checking the saved permissions.
- **No workspaces:** check the connection has an available folder and at least one enabled operation. Reselect a folder if its location or mount changed.
- **OAuth discovery failed:** copy the current URL again. For a custom hostname, verify [the entire route](docs/stable-url.md#verify-the-route), including discovery paths.
- **Old names still visible in chat:** previous responses remain in the conversation. Ask for a fresh `workspaces` call and compare it with **Connections**.
- **Server offline:** check that no second copy or other program is occupying port `47663`.

See [Security and recovery](SECURITY.md) before sharing sensitive folders. Terminal command execution (`execute_command`) is off by default and always requires per-request desktop approval.

## Development

### Run from source

Install Node.js 24.11 or later in the 24.x series, or Node.js 26, with npm. Install Go 1.25 or later. On macOS, `tar` is used to unpack `cloudflared`. On Linux, use the same graphical desktop and libraries listed under [runtime dependencies](#runtime-dependencies).

The first setup needs internet access to download npm packages, Electron, Go modules, and the pinned version of `cloudflared`. Run these commands from the repository root:

```sh
npm ci
npm test
npm start
```

`npm start` verifies the pinned `cloudflared` download, builds the Go helper, and opens the desktop app. A public tunnel starts when you request temporary web setup.

### Test and build

| Command | Scope |
| --- | --- |
| `npm run test:live` | Loopback HTTP, HTTPS proxy and simulated tunnel lifecycle. Requires the `openssl` CLI. |
| `npm run test:browser` | Browser pairing with Chrome |
| `npm run test:desktop` | Electron, isolated profile, two clients and permissions; requires a display |
| `npm run test:web` | **Opt-in public test** using a real temporary Cloudflare tunnel and a disposable read-only file |
| `npm run dist` | Native packages in `dist/` |
| `npm run dist:win` / `npm run dist:mac` | Windows x64 installer / Apple Silicon ZIP |

See [Contributing](CONTRIBUTING.md) for architecture, testing and packaging. Third-party components include [Lucide](ui/LUCIDE-LICENSE) and [cloudflared](https://github.com/cloudflare/cloudflared/blob/2026.12.2/LICENSE).
