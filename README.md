<a id="pc-use"></a>
<div align="center">
  <img src="ui/icon.png" width="96" height="96" alt="">
  <h1>PC Use</h1>
  <p><strong>Put your AI agents to work on your PC, from anywhere.</strong></p>
  <p>Connect ChatGPT, Claude or Gemini to your files, terminal, browser and desktop over MCP.<br>Grant per-folder permissions, review changes before they apply, and pause everything in one click.</p>
  <p>
    <a href="#features"><img alt="42 MCP tools" src="https://img.shields.io/badge/MCP-42_tools-7956b8?style=flat-square"></a>
    <a href="#download"><img alt="Linux, Windows and macOS" src="https://img.shields.io/badge/desktop-Linux_%C2%B7_Windows_%C2%B7_macOS-353650?style=flat-square"></a>
    <a href="https://github.com/Fayed99/PC_Use/actions/workflows/checks.yml"><img alt="Main branch checks" src="https://img.shields.io/github/actions/workflow/status/Fayed99/PC_Use/checks.yml?branch=main&amp;style=flat-square&amp;label=checks"></a>
  </p>
  <p><a href="#download">📦 Download</a> · <a href="#start">🚀 Quick start</a> · <a href="#features">⚡ Features</a> · <a href="#permissions">🛡️ Permissions</a> · <a href="#help">💡 Help</a> · <a href="#development">🛠️ Build from source</a></p>
</div>

PC Use runs a local [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) desktop server with **42 core tools** (plus 7 optional multi-device coordinator tools). **Sharing starts paused**, each assistant gets its own permission profile, and closing the window keeps PC Use running quietly in the system tray.

![PC Use Dashboard showing sharing controls, pending approvals and hourly activity](docs/dashboard.png)

<a id="download"></a>
## 📦 Download

Download the [latest release](https://github.com/Fayed99/PC_Use/releases/latest) without a GitHub account. Every package includes the app runtime, file helper and tunnel client.

| Your computer | Download | Getting started |
| --- | --- | --- |
| 🐧 Linux · x64 | [AppImage](https://github.com/Fayed99/PC_Use/releases/latest/download/PC-Use-linux-x64.AppImage) · [Debian / Ubuntu](https://github.com/Fayed99/PC_Use/releases/latest/download/pc-use_amd64.deb) · [Arch / Omarchy](https://github.com/Fayed99/PC_Use/releases/latest/download/pc-use-x86_64.pacman) | Make the AppImage executable and open it, or install the package for your distribution. |
| 🪟 Windows · x64 | [Setup.exe](https://github.com/Fayed99/PC_Use/releases/latest/download/PC-Use-Setup-x64.exe) | Run the installer for your Windows account. |
| 🍎 macOS · Apple Silicon | [DMG](https://github.com/Fayed99/PC_Use/releases/latest/download/PC-Use-mac-arm64.dmg) · [ZIP](https://github.com/Fayed99/PC_Use/releases/latest/download/PC-Use-mac-arm64.zip) | Open the disk image or extract the ZIP, then drag PC Use into Applications. |

> [!NOTE]
> Installers are unsigned and the macOS build is unnotarized, so your OS may warn on first launch. [Verify SHA-256 checksums](https://github.com/Fayed99/PC_Use/releases/latest/download/SHA256SUMS.txt) or [build from source](#development).

<a id="start"></a>
## 🚀 Quick start

1. **Share a test folder.** Create a folder with `hello.txt`, open PC Use → **File access**, click **Add folder**, and save a connection with **Read only**.
2. **Choose a connection route** in **Server setup**:

| Use case | Route | Setup |
| --- | --- | --- |
| Regular remote access | **External connection** | Use Tailscale Funnel, Cloudflare Named Tunnel, Caddy, ngrok, Pinggy, localhost.run or the [self-hosted relay](docs/relay.md). [Compare all 7 providers](docs/connections.md). |
| Quick web test | **Temporary connection** | Click **Start temporary setup** and copy the verified `/mcp` URL. No domain needed. |
| Same computer | **Local app & advanced** | Create a local key and connect over Streamable HTTP with `Authorization: Bearer <local-key>`. |

3. **Pair your assistant.** Add the MCP URL in [ChatGPT](https://chatgpt.com/plugins), [Claude](https://claude.ai/customize/connectors) or [Gemini](https://gemini.google.com/apps). When prompted for OAuth, verify the hostname and enter the five-minute pairing code **only on the PC Use pairing page**.
4. **Resume sharing** and try:

> Use PC Use to list my workspaces, find `hello.txt`, and tell me what it says.

<details>
<summary>🖼️ Connection setup screenshots</summary>

![Server setup with temporary, external and local connection options](docs/guided-setup.png)

![Seven external providers with commands for the selected option](docs/connection-providers.png)

</details>

<a id="features"></a>
## ⚡ Features

| Feature | What it includes | Platforms |
| --- | --- | --- |
| 📁 **File & folder access** | Rooted browse, read, write, create, modify, copy, move, rename, native OS Trash, image & binary chunk reads, and unified diff previews. | Linux · Windows · macOS · Headless |
| 🔍 **Search, documents & archives** | Metadata/date filtering (`find_files`), [local semantic & content search](docs/search.md), duplicate detection, folder snapshots, document extraction (PDF, DOCX, ODT, XLSX, PPTX, HTML, RTF), and safe ZIP compress/extract. | Linux · Windows · macOS · Headless |
| ↩️ **Batch edits & recovery** | Review up to 32 file operations in one approval (`bulk_files`), undo recent text edits, and capture/restore text checkpoints in **Recovery**. | Linux · Windows · macOS |
| 💻 **Terminals & developer tools** | One-off commands (`execute_command`), interactive shells (`sh`, `bash`, `zsh`, `cmd`, `powershell`), and fixed presets for Git, GitHub CLI, npm, Go, Docker/Podman, Postgres/MySQL, services, ports, hardware, GPU, and logs. | Linux · Windows · macOS |
| 📦 **Sandboxed environments** | Run commands natively or in **Restricted** (offline copy), **Development** (networked copy), or **Disposable** (empty) [sandboxes](docs/sandbox.md) via Bubblewrap or Docker/Podman—with verified Linux desktop session inheritance for native GUI commands. | Linux (Bubblewrap / Containers) · Windows & macOS (Containers) |
| 🌐 **Isolated & shared browser** | Dedicated Chromium browser (`browser`) for navigation, DOM inspect, click, fill, submit, console/network logs, and screenshots—plus optional [signed-in tab sharing](docs/feature-preview.md#shared-browser-tabs) with file transfers via the Chrome/Firefox extension. | Linux · Windows · macOS |
| 📸 **Screen, clipboard & OCR** | Monitor listing, screenshots, clipboard read/write, and local Tesseract OCR (`desktop`), with persistent user-authorized **PipeWire** sessions on Linux Wayland so the source picker appears only once. | Linux (X11 & Wayland) · Windows · macOS |
| 🎯 **Selected running apps** | Inspect controls, click buttons, and type into owner-approved app instances via native accessibility APIs without granting global mouse/keyboard access. [Details](docs/feature-preview.md#selected-running-apps). | Linux (AT-SPI) · Windows (UIA) · macOS (Accessibility) |
| 🖱️ **Desktop input & app launcher** | System-wide pointer, keyboard, window focus/close (`xdotool`, `ydotool`, `wtype`, Hyprland Lua & legacy `hyprctl`, Sway `swaymsg`), and allowlisted [app & HTTP(S) URL launching](docs/platforms.md#linux-desktop-launches) (`input`). | Linux (X11 & Wayland) |
| 🔕 **Silent background mode** | Runs in the system tray independently of panel visibility, processes allowed MCP requests silently without stealing focus, surfaces **Approvals** only when required, and restores focus to the previous app afterward. | Linux · Windows · macOS |
| ⏱️ **Visual automations & schedules** | Interactive [workflow canvas](docs/workflows.md) with delay, interval, calendar (UTC), file-event, and signed webhook triggers, conditional steps, retries, and rollback (`workflow_create`, `schedule`). | Linux · Windows · macOS |
| 🔌 **MCP servers, plugins & skills** | [Browse the MCP Registry](docs/registry.md), [check JSON configs offline](docs/integration-check.md), connect [external MCP servers](docs/mcp-servers.md) with per-call approval, run [local read-only plugins](docs/plugins.md), and share reviewed [`SKILL.md` files](docs/skills.md). | Linux · Windows · macOS |
| 🖥️ **Multi-device coordinator** | Coordinate multiple SSH-reachable machines with per-worker folder rules, health checks, parallel named jobs, and workflows ([setup guide](docs/devices.md)). | Linux · Windows · macOS · Headless |
| 🌍 **Remote, local & headless** | Streamable HTTP (`127.0.0.1:47663`), Quick Tunnel, WSS relay, or permanent HTTPS with OAuth 2.1 + PKCE, plus [read-only stdio mode](docs/feature-preview.md#headless-access) (`headless.cjs`) for servers. | Linux · Windows · macOS · Headless |
| ⚙️ **System monitor & settings** | Live CPU, memory, disk, battery, running terminals, feature compatibility report, UI layout/accessibility preferences, and GitHub Releases update checks. | Linux · Windows · macOS |

Explore the full [tool guide & limits](docs/feature-preview.md) and [platform support matrix](docs/platforms.md).

<details>
<summary>🖼️ Feature previews & setup guides (Automations, Shared browser tabs, Selected apps)</summary>

#### Visual automations
![Automations canvas with a delay, a file read and a conditional file creation](docs/automations.png)

Track and filter approved workflows in [My automations](docs/my-automations.png).

#### Shared browser tabs (optional extension)
1. Install the Chromium or Firefox extension from the [latest release](https://github.com/Fayed99/PC_Use/releases/latest) (or build locally with `npm run extension` and load `dist/browser-extension/chromium` or `dist/browser-extension/firefox/manifest.json`).
2. Set **Browser automation** to **Ask every time**, click **Share browser tab**, and paste the two-minute code into the extension on the single tab you want to share.
3. Ask the agent to call `browser` with `target: "shared"` and `action: "list"`. Click **Stop tab sharing** in PC Use or the extension at any time (sessions also expire automatically after one hour or on origin change).

#### Selected running apps
1. Open the target app, then go to **Connections → Edit access → Mouse, keyboard and apps**.
2. Choose **Selected running apps → List running apps**, select the exact running instance, and save.

#### UI customization
[Settings preview](docs/settings.png) · [Dropdown preview](docs/dropdown.png) · [Compact sidebar preview](docs/settings-compact.png) · [Plugin catalog preview](docs/plugins.png)

</details>

<a id="permissions"></a>
## 🛡️ Permissions & security

- **Granular rules**: Every connection has independent **Off**, **Ask every time**, or **Allow** permissions per workspace and tool. Sensitive tools stay on **Ask every time** by default.
- **Visual approvals**: Pending edits display unified diffs so you can approve or deny before anything changes.
- **Trusted sessions & time limits**: Temporarily bypass **Ask every time** for selected tools/folders (`15m`, `1h`, `8h`, or until pause), or set an automatic expiration timer on any connection.
- **Emergency stop**: Click **Dashboard → Emergency stop** or press `Ctrl+Shift+F12` to pause sharing, sign out all agents, cancel pending approvals, stop built-in tunnels/relays, and release active screen capture sessions.
- **Activity & audit export**: Search the last 1,000 events in **Activity** (with typed text and credentials redacted) and export a local JSON audit report.

![A proposed edit changes Monday to Tuesday. The owner can deny it or approve it once.](docs/approval.png)

> [!WARNING]
> Native terminal commands run with your OS account’s permissions and can reach files outside shared folders. Screen and clipboard access can expose private data. Use **Restricted** sandboxes for untrusted code and review every approval carefully. [Read the security and recovery guide](SECURITY.md).

<a id="help"></a>
## 💡 Troubleshooting

<details>
<summary>My assistant connects but cannot see a folder</summary>

Adding a folder to **Workspaces** alone grants no access. Open **Connections → Edit access**, enable **Browse** and **Read text** for that folder, save, and resume sharing.

</details>

<details>
<summary>My link stopped working after a restart</summary>

Temporary links rotate on restart and local keys expire after one hour or on app quit. For a stable URL across restarts, configure a [permanent external route](docs/stable-url.md#verify-the-route).

</details>

<details>
<summary>The local server is offline</summary>

Check if another copy of PC Use or another process is using port `47663`, then restart PC Use.

</details>

<details>
<summary>Which optional system tools are used?</summary>

- **Linux**: Standard Electron libraries (plus [FUSE 2](https://docs.appimage.org/user-guide/troubleshooting/fuse.html) for AppImage), Bubblewrap (`bwrap`) for process sandboxes, `xdotool` (X11) or `ydotool` + `wtype` + `hyprctl`/`swaymsg` (Wayland) for global desktop input.
- **All platforms**: Poppler (`pdftotext`) for complex PDFs, Tesseract for local OCR, Docker/Podman for container sandboxes, and the relevant CLIs (`git`, `gh`, `npm`, `go`, etc.) for Developer presets.

</details>

<a id="development"></a>
## 🛠️ Build from source

Requires Git, Node.js 26 with npm, and Go 1.25+.

```sh
git clone https://github.com/Fayed99/PC_Use.git
cd PC_Use
npm ci
npm test
npm start
```

[Platform support](docs/platforms.md) · [Contributing and testing](CONTRIBUTING.md) · [Security and recovery](SECURITY.md) · [Report a bug](https://github.com/Fayed99/PC_Use/issues/new) · [Back to top ↑](#pc-use)
