<a id="pc-use"></a>
<div align="center">
  <img src="ui/icon.png" width="96" height="96" alt="">
  <h1>PC Use</h1>
  <p><strong>Put your AI agents to work on your PC, from anywhere.</strong></p>
  <p>Connect ChatGPT, Claude or Gemini to your files, terminal and a dedicated browser.<br>Give one agent read-only access, let another run tests, and pause them all in one click.</p>
  <p>
    <a href="#features"><img alt="42 MCP tools" src="https://img.shields.io/badge/MCP-42_tools-7956b8?style=flat-square"></a>
    <a href="#download"><img alt="Linux, Windows and macOS" src="https://img.shields.io/badge/desktop-Linux_%C2%B7_Windows_%C2%B7_macOS-353650?style=flat-square"></a>
    <a href="https://github.com/Fayed99/PC_Use/actions/workflows/checks.yml"><img alt="Main branch checks" src="https://img.shields.io/github/actions/workflow/status/Fayed99/PC_Use/checks.yml?branch=main&amp;style=flat-square&amp;label=checks"></a>
  </p>
  <p><a href="#download">📦 Download</a> · <a href="#start">🚀 Quick start</a> · <a href="#features">⚡ What you can build</a> · <a href="#permissions">🛡️ Permissions</a> · <a href="#help">💡 Help</a> · <a href="#development">🛠️ Build from source</a></p>
</div>

> **“The checkout page broke. Reproduce it on localhost, check the browser console, and find the code responsible. Show me the patch before you apply it. Then rerun the tests and take a screenshot.”**

With the right permissions, your agent can do that entire job in one conversation. It can inspect the page in a separate browser, search your project, propose a file edit and run your test suite. You can review the diff in PC Use and see the result in chat.

![PC Use Dashboard showing sharing controls, pending approvals and hourly activity](docs/dashboard.png)

### One computer, different jobs for each agent

| | Give an agent a job | Choose its access |
| --- | --- | --- |
| 🧑‍💻 **Developer** | Trace a failing test, patch the code and verify the fix on localhost. | Project files, terminal sessions and an isolated browser. |
| 🎬 **Creator** | Match subtitle files to scripts, flag missing episodes and organize the final exports. | Search, read and rename in your production folders. Review a batch of up to 32 file operations at once. |
| 📚 **Researcher** | Search a folder of PDFs and notes for related ideas, then draft a sourced brief. | Read the source folder and create files in a separate drafts folder. |
| ⏱️ **Build assistant** | Run a build when PC Use updates a project file, or schedule a test run for later. | Scheduled requests and command access. Each run checks both permissions. |

PC Use runs a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server on your computer. Connect locally or pair a compatible web assistant over HTTPS. **Sharing starts paused.** Create a separate profile for each agent that needs different permissions. Keep the computer awake and PC Use open for remote work.

<a id="download"></a>
## 📦 Get PC Use

Download the [latest release](https://github.com/Fayed99/PC_Use/releases/latest) without a GitHub account. Each package includes the runtime, file helper and tunnel client.

| Your computer | Download | Getting started |
| --- | --- | --- |
| 🐧 Linux · x64 | [AppImage](https://github.com/Fayed99/PC_Use/releases/latest/download/PC-Use-linux-x64.AppImage) · [Debian / Ubuntu](https://github.com/Fayed99/PC_Use/releases/latest/download/pc-use_amd64.deb) · [Arch / Omarchy](https://github.com/Fayed99/PC_Use/releases/latest/download/pc-use-x86_64.pacman) | Make the AppImage executable and open it, or install the package for your distribution. |
| 🪟 Windows · x64 | [Setup.exe](https://github.com/Fayed99/PC_Use/releases/latest/download/PC-Use-Setup-x64.exe) | Run the installer for your Windows account. |
| 🍎 macOS · Apple Silicon | [DMG](https://github.com/Fayed99/PC_Use/releases/latest/download/PC-Use-mac-arm64.dmg) · [ZIP](https://github.com/Fayed99/PC_Use/releases/latest/download/PC-Use-mac-arm64.zip) | Open the disk image or extract the ZIP, then drag PC Use into Applications. |

> [!NOTE]
> The installers are unsigned and the Mac build is unnotarized. Your operating system may warn you or block launch. [Verify the SHA-256 checksums](https://github.com/Fayed99/PC_Use/releases/latest/download/SHA256SUMS.txt) or [build from source](#development).

<a id="start"></a>
## 🚀 Try it with one folder

1. **Make a test folder.** Put a file called `hello.txt` inside it. Open PC Use and choose **File access**.
2. **Give your assistant read access.** Name the connection, choose **Add folder**, and select the test folder. Click **Read only → Review access → Save connection**.
3. **Connect your assistant.** Open **Server setup**, select the saved connection and choose a route below.
4. **Resume sharing.** Check every saved connection first. **Resume sharing** enables requests for all of them. Keep PC Use open.

| Where is your assistant? | Choose in Server setup | What to do next |
| --- | --- | --- |
| Regular remote access | **External connection** | Start with Tailscale Funnel or Cloudflare Named Tunnel. [Compare all seven providers](docs/connections.md). Save the HTTPS address and click **Check link**. |
| Quick web test | **Temporary connection** | Click **Start temporary setup**. Once verified, copy the full URL ending in `/mcp`. No domain needed. |
| On this computer | **Local app & advanced options** | Create a local key. Configure Streamable HTTP with the displayed URL and `Authorization: Bearer <local-key>`. |

**For web assistants**, open [ChatGPT](https://chatgpt.com/plugins), [Claude](https://claude.ai/customize/connectors) or [Gemini](https://gemini.google.com/apps) and add the MCP URL. Choose OAuth if prompted. Verify the hostname and callback, then enter the five-minute pairing code **only on the PC Use pairing page**. Availability depends on your account and workspace settings.

<details>
<summary>🖼️ See the connection setup screen</summary>

![Server setup with temporary, external and local connection options](docs/guided-setup.png)

**Have a VPS?** [Run the self-hosted PC Use relay](docs/relay.md) for a stable HTTPS address. Your desktop connects outbound. Only use a server you trust with your files and credentials.

**Want to skip Cloudflare and Tailscale?** Choose ngrok, localhost.run, Pinggy, a VPS with Caddy or your own HTTPS relay. PC Use shows the commands for your local port.

![Seven external providers with commands for the selected option](docs/connection-providers.png)

</details>

**Try this prompt**

> Use PC Use to list my workspaces. Find hello.txt in the test folder and tell me what it says.

<a id="features"></a>
## ⚡ Features

### File & Workspace Operations
- **Rooted file access**: Browse folders, read/write/create/modify UTF-8 text, read images & binary chunks, copy, move, rename, and send to native OS Trash.
- **Search & analysis**: Filter files by name/extension/size/date (`find_files`), local semantic/content search (`semantic_search`), duplicate detection by content (`duplicates`), metadata inspection (`metadata`), and folder change snapshots (`snapshot`).
- **Documents & archives**: Extract readable text from PDF, DOCX, ODT, XLSX, PPTX, HTML, and RTF files (`extract_document`), plus safe ZIP compression and extraction (`compress_zip`, `extract_zip`).
- **Batch edits & recovery**: Review up to 32 file operations in one approval (`bulk_files`), preview unified text diffs before approving, restore recent edits, and capture/restore text checkpoints in **Recovery**.

### Terminal, Developer Tools & Sandboxes
- **Commands & interactive terminals**: Run one-off shell commands (`execute_command`) or persistent background shells (`sh`, `bash`, `zsh`, `cmd`, `powershell`) with live output streaming, stdin input, and owner cancellation (`terminal_start`, `terminal_read`, `terminal_input`, `terminal_cancel`).
- **Developer presets**: Fixed, reviewable commands for Git, GitHub CLI, npm, Go, Docker/Podman, Compose logs, PostgreSQL/MySQL databases, processes, services, listening ports, network interfaces, installed apps, hardware, GPU telemetry, and system logs.
- **Sandboxed command environments**: Run commands natively or isolated in **Restricted** (no network, temporary copy), **Development** (networked temporary copy), or **Disposable** (empty workspace) modes using Linux Bubblewrap or Docker/Podman containers.
- **Verified Linux desktop env inheritance**: Native Linux commands safely inherit verified local Wayland/X11 session variables (`DISPLAY`, `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`, `XAUTHORITY`) while stripping host secrets and credentials.

### Desktop, Browser & Screen Automation
- **Isolated & shared browser**: Dedicated Chromium browser window (`browser`) for navigation, DOM inspection, clicking, filling forms, submitting, console/network logs, and screenshots—plus optional signed-in tab sharing via the Chrome/Firefox browser extension with file upload/download support.
- **Screen capture, clipboard & OCR**: Capture monitors and screenshots, read/write the clipboard, and run local Tesseract OCR (`desktop`). On Linux Wayland, persistent user-authorized **PipeWire** sessions reuse a single portal authorization until sharing pauses, stops, or is revoked.
- **Selected running apps control**: Target specific owner-approved app instances via native accessibility APIs (Linux AT-SPI, Windows UI Automation, macOS Accessibility) without enabling global pointer/keyboard access.
- **Linux desktop input & app launcher**: System-wide pointer, keyboard, window listing/focus/close (X11 `xdotool`, Wayland `ydotool`/`wtype`, Hyprland legacy & Lua `hyprctl`, Sway `swaymsg`), plus allowlisted app and HTTP(S) URL launching (`input`).
- **Silent background operation**: MCP requests execute silently in the background without stealing focus or popping up the panel; PC Use runs in the system tray independently of panel visibility, surfaces **Approvals** only when explicit approval is needed, and restores focus to the previous app afterward on Linux, Windows, and macOS.

### Automations, Extensions & Multi-Device
- **Visual automations & schedules**: Build and authorize multi-step workflows on an interactive canvas with delay, interval, calendar (UTC), file-event, and signed webhook triggers, conditional steps, retries, and rollback (`workflow_create`, `schedule`).
- **External MCP servers & Registry**: Search the official MCP Registry, check existing assistant JSON configs offline, connect local or remote HTTPS MCP servers, and gate every external tool call behind approval.
- **Local plugins & skills**: Share read-only project tool shortcuts via local JSON plugin manifests and review/share `SKILL.md` files per connection.
- **Multi-device coordinator**: Coordinate multiple machines over OpenSSH with per-worker folder rules, health checks, parallel jobs, and workflows (`devices.cjs`).
- **Headless stdio mode**: Expose read-only file and insight tools over MCP stdio on servers without a desktop UI (`headless.cjs`).

### Connectivity, Security & Controls
- **Flexible connections**: Local loopback Streamable HTTP (`127.0.0.1:47663`), one-click temporary Cloudflare Quick Tunnel, self-hosted WSS relay, or permanent HTTPS via Tailscale Funnel, Cloudflare Named Tunnel, Caddy, ngrok, Pinggy, or localhost.run—with OAuth 2.1 + PKCE pairing.
- **Per-connection & per-folder permissions**: Independent **Off / Ask every time / Allow** rules per tool and folder, temporary **Trusted sessions**, automatic access time limits, and one-click revocation.
- **Emergency stop & auditability**: Instant **Emergency stop** button and global `Ctrl+Shift+F12` shortcut to pause sharing, sign out agents, stop tunnels/relays, and release screen capture; searchable 1,000-event Activity log with credential redaction and JSON audit export.
- **System monitor & built-in updates**: Live CPU, memory, disk, battery, and feature compatibility report, customizable UI preferences, and rate-limit-resilient GitHub Releases update checks for Linux, Windows, and macOS.

## ⚡ What 42 tools let you do together

### 🧑‍💻 Go from a bug report to a verified fix

Inspect Git changes, start a development server, follow its terminal output and open the local site in PC Use’s browser. Your agent can inspect the page, click a button, fill a form, read console errors and capture a screenshot. The browser has its own session, so it won’t inherit your personal tabs or signed-in accounts.

> “Start the app, open the sign-in page and try submitting an empty form. Show me the validation message and any failed network requests.”

### 🧩 Let an agent work in a tab where you’re already signed in

Ask your agent to open a report, download its CSV and summarize it while you work in another tab. PC Use keeps its isolated browser as the default. To share one signed-in tab, use the optional extension on the same computer as PC Use.

1. Run `npm run extension` after installing project dependencies. In Chrome, Chromium, Brave or Edge, open the extensions manager, enable **Developer mode**, choose **Load unpacked** and select `dist/browser-extension/chromium`. For Firefox testing, open `about:debugging#/runtime/this-firefox` and temporarily load `dist/browser-extension/firefox/manifest.json`. Firefox removes temporary extensions on restart. If using a release ZIP, extract it first.
2. Under **Connections → Edit access**, set **Browser automation** to **Ask every time** and save. Resume sharing. Choose **Share browser tab**, select the workspace and get a two-minute code.
3. On the intended tab, open the extension, verify the displayed site, paste the code and choose **Share this tab**. Keep the code out of chat.
4. Ask the agent to use the `browser` tool with `target: "shared"` and `action: "list"`, then pass the returned `tab` and the same target and workspace on each action.

**The connection can act as you on that site.** Forms, screenshots and files can expose private data. Automatic or trusted access can skip prompts. Keep desktop input, screen capture and shell access off for a browser-only assistant. Click **Stop tab sharing** in PC Use or stop from the extension. Sharing ends within an hour, when the tab closes or changes origin, or when you pause PC Use. [Limits and supported actions](docs/feature-preview.md#shared-browser-tabs).

### ⏱️ Approve a workflow and let it run while you’re away

![Automations canvas with a delay, a file read and a conditional file creation](docs/automations.png)

Track approved workflows in [My automations](docs/my-automations.png). Search by name, connection or folder, filter by status and inspect each run.

> “In one minute, open my local dashboard in an isolated browser, read the status panel and save it to a new report.txt. Run once.”

Enable **Scheduled requests**, **Browser automation** and **Create** for the same workspace. You can leave them on **Ask every time**. Build the steps in **Automations** or ask your assistant to propose a `workflow_create` plan. Review the exact steps in **Approvals**, then choose **Authorize workflow**. That approval covers the listed steps for the approved number of runs. Other requests still follow your normal rules.

Schedule a plan for weekday mornings in UTC, trigger it from a signed webhook, or wait for a burst of Markdown edits in one folder to finish. A file step can check a status file before writing a report. File events come from PC Use operations on the same sign-in. Leave the desktop app open with sharing enabled. Review results, resume paused workflows or remove them under **Tasks → Scheduled requests**. [Workflow examples, security and limits](docs/workflows.md).

### 🗂️ Turn a messy drive into an organized workspace

Find duplicates by content, [rank related notes and source files locally](docs/search.md), extract document text, compare folder scans and move files in batches. Preview proposed text changes and undo recent supported edits while PC Use stays open.

> “Find duplicate files in Downloads, group them by size and show me how much space I could recover. Leave the files in place.”

### 🖥️ Coordinate several machines from one conversation

> “Run the approved checks on both builders. If both pass, copy the report to my review server.”

The optional coordinator adds seven MCP tools to the 42 core tools. Choose a device by name, check its health, browse shared files, run predefined jobs in parallel or start an owner-defined workflow. Each worker enforces its own folder, file permissions and named jobs. PC Use uses OpenSSH and keeps device keys out of chat.

[Set up a coordinator and workers](docs/devices.md) · Requires SSH setup on reachable machines. The desktop grant lasts up to one hour. The standalone coordinator also works without a desktop.

### 🌍 Work from another device

Connect a web assistant through a temporary link or [choose one of seven external routes](docs/connections.md). A stable HTTPS address lets you return to the same computer across sessions. For a server without a desktop, use [read-only access over standard I/O](docs/feature-preview.md#headless-access) through an SSH client.

### 🖥️ See what’s happening on the machine

Check CPU, memory, disk and battery readings, follow running terminals, or stop a job. On supported desktops, agents can request screenshots, clipboard access and OCR. Use **Selected running apps** for supported accessibility controls. System-wide mouse and keyboard input is available on Linux only. Use the **Browser only** preset to keep interactions inside PC Use’s separate browser.

Open **System → Feature compatibility** to check this computer’s prerequisites. Explore the [tool guide and limits](docs/feature-preview.md) or [platform coverage](docs/platforms.md).

<a id="permissions"></a>
## 🔌 Connect more MCP servers

**Have a skill from another assistant?** [Review its SKILL.md file offline](docs/skills.md), save a private copy and share it with selected connections. For example, give one assistant your meeting notes format while keeping your code review checklist private.

**Looking for a new integration?** Open **MCP servers → Browse registry** to [search the official MCP Registry](docs/registry.md), filter by transport and review setup requirements before connecting.

**Already have a configuration from another assistant?** Open **MCP servers → Check JSON file** for an [offline compatibility report](docs/integration-check.md). Review which entries fit PC Use and which need changes before you run any code.

Connect a local server or a public HTTPS endpoint under **MCP servers**. Give one assistant a documentation search tool and another a different set of tools. Every external call shows the server, tool and arguments for your approval. Pausing sharing disconnects all servers.

[Set up an MCP server and review the security limits](docs/mcp-servers.md)

## 🧩 Give your agent project shortcuts

Turn “search our docs” into a reusable tool. Open the [plugin catalog](docs/plugins.png) under **Plugins & skills** to review the [Project Notes example](examples/plugins/project_notes.json). Enable it under **Plugins** for one saved connection. Your agent can then use `plugin_list` and `plugin_run` to search the docs folder or read the README. Existing folder rules and approval prompts still apply. Pausing sharing clears the grants.

[Build a read-only plugin with the local SDK](docs/plugins.md)

## 🛡️ Decide where your agent needs you

Each connection has its own folder rules. Choose **Off**, **Ask every time** or **Allow** for each available action. For a first edit, set **Modify** to **Ask every time**. Open **Approvals** to compare the current text with the proposed change.

### 📦 Test a change without writing to your project

Choose **Connections → Edit access → Command environment**. Restricted mode runs commands on a temporary copy with networking disabled. Development allows network access. Disposable starts empty. Native runs directly on the host. The owner can also create text checkpoints in Recovery before editing files. [Sandbox requirements and limits](docs/sandbox.md).

### 🎯 Give an assistant access to one app

1. Open the app, then choose **Connections → Edit access** in PC Use.
2. Set **Mouse, keyboard and apps** to **Ask every time**. Under **Desktop input scope**, choose **Selected running apps → List running apps**.
3. Check the exact instance, review the connection and save. New connections start with an empty selection. Restarting an approved app requires selecting its new instance.

The agent can inspect accessible controls, press buttons and replace text in supported fields. It cannot send raw desktop clicks or shortcuts in this mode. An app can still open other apps or change files. Keep shell, terminal, clipboard and screen permissions off if the assistant only needs one app. [Platform requirements and limitations](docs/feature-preview.md#selected-running-apps).

### 🐧 Open an app on your Linux desktop

Ask your agent to use `input` with `action: "launch"` and `app: "firefox"`, or choose `app: "browser"` with an HTTP or HTTPS `url` for the default browser. This opens a real desktop application that can stay open after the command ends. It requires system-wide desktop access and a native command environment. Keep **Ask every time** enabled and review the destination. [Supported apps, terminal shortcuts and troubleshooting](docs/platforms.md#linux-desktop-launches)

### ⚙️ Make PC Use fit your screen

Open **Settings** to choose your startup page, text size, spacing, hints and motion preferences. File size limits and update checks live there too. The sidebar switches to icons in narrow windows. Hover over an icon for its label. Use **Back** and **Forward** to revisit sections without losing your access draft. Hover over either button to see where it leads. [Desktop preview](docs/settings.png) · [Dropdown preview](docs/dropdown.png) · [Compact preview](docs/settings-compact.png)

### 🛑 Emergency stop

Use **Dashboard → Emergency stop** or press **Ctrl+Shift+F12** where supported. PC Use pauses sharing, signs out all agents, cancels pending approvals and stops the built-in temporary link and relay connection. Saved permissions stay in place. Review them and pair again before resuming. Stop external tunnels separately. For a short break, **Pause sharing** keeps local sign-ins valid.

Upgrading with existing mouse or keyboard access? Open **Connections** and choose **Keep off** or **Restore previous rules** for each affected connection. Desktop input stays blocked until you choose. Restoring automatic control requires an extra confirmation because input can affect any app.

### ⏱️ Work without repeated approvals

- **For one session**, go to **Connections → Trusted session**. Check the tools and folders you need, then choose 15 minutes, one hour, eight hours or until sharing pauses. Only actions set to **Ask every time** appear here.
- **For ongoing access**, open **Edit access**, choose **Allow** for the specific tools, review the changes and confirm automatic access. The Full access preset keeps sensitive tools on **Ask every time**.
- **To stop**, choose **End session** for that connection or **Pause sharing** for all connections. Temporary trust applies to every sign-in using the same saved connection. It never enables an action set to Off. Bulk file operations still require one review per batch.

**See what happened.** Search **Activity** by agent, action, shortcut or outcome. The latest 1,000 events include requested clicks and shortcuts. Typed text is hidden. **Export activity** saves a local JSON report with request IDs and outcomes. Review names and input summaries before sharing it.

![A proposed edit changes Monday to Tuesday. The owner can deny it or approve it once.](docs/approval.png)

> [!WARNING]
> Ordinary terminal commands run with your OS account’s permissions and can reach files outside the selected folder. Screen and clipboard requests can expose private data. Review each request carefully. [Read the security and recovery guide](SECURITY.md).

**Pause sharing** stops new requests across connections. **Revoke** removes one connection. **Set time limit** turns off that connection’s permissions automatically after 15 minutes, one hour or eight hours.

<a id="help"></a>
## 💡 Troubleshooting

<details>
<summary>My assistant connects but cannot see a folder</summary>

Check **Connections → Edit access**. Adding a folder to Workspaces alone grants no access. Enable Browse and Read text for the intended connection, save, then resume sharing. Ask the assistant to call `workspaces` again.

</details>

<details>
<summary>My link stopped working after a restart</summary>

Temporary links change on restart. Copy the current `/mcp` URL and reconnect. Local keys expire after one hour or when the app closes. For a permanent address, [verify the whole route](docs/stable-url.md#verify-the-route), including OAuth discovery.

</details>

<details>
<summary>The local server is offline</summary>

Check whether another copy of PC Use or another program is using port `47663`. In **Server setup**, use **Copy AI help prompt** for troubleshooting steps without including your pairing code or key.

</details>

<details>
<summary>Which extra tools do I need?</summary>

Linux needs a graphical desktop and standard Electron libraries. The AppImage may need [FUSE 2](https://docs.appimage.org/user-guide/troubleshooting/fuse.html). The Debian and Pacman packages declare their runtime dependencies.

Optional tools include Poppler for complex PDFs, Tesseract for OCR, Bubblewrap for isolated Linux terminal sessions and Tailscale for Funnel URLs. Developer actions require the relevant command-line programs on your computer.

</details>

<a id="development"></a>
## 🛠️ Run from source

Install Git, Node.js 26 with npm, and Go 1.25 or newer. The first setup downloads dependencies and the pinned tunnel client. A public tunnel starts only when you request one.

```sh
git clone https://github.com/Fayed99/PC_Use.git
cd PC_Use
npm ci
npm test
npm start
```

[Platform support](docs/platforms.md) · [Contributing and testing](CONTRIBUTING.md) · [Security and recovery](SECURITY.md) · [Report a bug](https://github.com/Fayed99/PC_Use/issues/new) · [Back to top ↑](#pc-use)
