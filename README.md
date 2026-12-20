<a id="pc-use"></a>
<div align="center">
  <img src="ui/icon.png" width="96" height="96" alt="">
  <h1>PC Use</h1>
  <p><strong>Choose what your AI assistant can do on your computer.</strong></p>
  <p>Share a folder, review a proposed edit, or approve a terminal command.<br>Manage each assistant separately from one desktop app.</p>
  <p>
    <a href="https://github.com/Fayed99/PC_Use/actions/runs/50672202275"><img alt="Tested preview v0.5.0" src="https://img.shields.io/badge/preview-v0.5.0-7956b8?style=flat-square"></a>
    <a href="https://github.com/Fayed99/PC_Use/actions/workflows/checks.yml"><img alt="Main branch checks" src="https://img.shields.io/github/actions/workflow/status/Fayed99/PC_Use/checks.yml?branch=main&amp;style=flat-square&amp;label=checks"></a>
    <a href="https://modelcontextprotocol.io/"><img alt="Model Context Protocol" src="https://img.shields.io/badge/protocol-MCP-4263ba?style=flat-square"></a>
  </p>
  <p><a href="#download">📦 Download</a> · <a href="#start">🚀 Quick start</a> · <a href="#features">🧰 Features</a> · <a href="#help">💡 Help</a> · <a href="#development">🛠️ Build</a></p>
</div>

![PC Use dashboard with two connected assistants, one pending edit and recent file activity](docs/dashboard.png)

PC Use runs a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server on your computer. For example, you can let a research assistant read your sources while a writing assistant asks before changing a draft. **Sharing starts paused.**

<a id="download"></a>
## 📦 Get PC Use

The [latest source](package.json) includes the new remote connection chooser. [Run from source](#development) to try it.

**v0.5.0 preview** · The packaged app passed desktop tests on all three platforms. Sign in to GitHub, download the ZIP for your computer, then extract it to find the installer. The app bundles its runtime, file helper and tunnel client.

| Your computer | Download | Inside the ZIP |
| --- | --- | --- |
| 🐧 Linux · x64 | [Linux build](https://github.com/Fayed99/PC_Use/actions/runs/50672202275/artifacts/17384622100) | AppImage, Debian and Pacman packages |
| 🪟 Windows · x64 | [Windows build](https://github.com/Fayed99/PC_Use/actions/runs/50672202275/artifacts/17384791612) | Setup `.exe` |
| 🍎 macOS · Apple Silicon | [Mac build](https://github.com/Fayed99/PC_Use/actions/runs/50672202275/artifacts/17384537845) | `.dmg` and app ZIP |

> [!NOTE]
> These are unsigned [GitHub Actions builds](https://github.com/Fayed99/PC_Use/actions/runs/50672202275). The Mac build is unnotarized. The downloads expire on March 20, 2027. If unavailable, check [Releases](https://github.com/Fayed99/PC_Use/releases) or [run from source](#development).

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

**Want to skip Cloudflare and Tailscale?** Choose ngrok, localhost.run, Pinggy, a VPS with Caddy or your own HTTPS relay. PC Use shows the commands for your local port.

![Seven external providers with commands for the selected option](docs/connection-providers.png)

</details>

**Try this prompt**

> Use PC Use to list my workspaces. Find hello.txt in the test folder and tell me what it says.

<a id="features"></a>
## 🧰 What can I do?

| | Example request | Permission to review |
| --- | --- | --- |
| 🔎 Search | “Find notes related to train travel in this folder.” | Semantic search and Read text |
| 📝 Edit | “Change Monday to Tuesday in the project brief.” | Modify |
| 🗂️ Organize | “Find duplicate files and show me the matching paths.” | Find duplicates |
| 💻 Develop | “Run the test suite and show me the output.” | Run commands or Terminal sessions |
| 🌐 Browse | “Open my localhost app and inspect the sign-in form.” | Browser automation |
| 🖥️ Desktop | “Read the text on my screen.” | Screen and clipboard |
| ⏰ Schedule | “Ask me to approve a build in 15 minutes.” | Scheduled requests and Run commands |

Browser automation uses separate windows. OCR needs Tesseract. Mouse and keyboard control currently require Linux. Check **System & tasks → Feature compatibility report** to see which capabilities are available on your computer, **System & tasks** for running sessions, and **Activity** for request history and recent text edits you can undo.

[Explore tools, limits and headless access →](docs/feature-preview.md) · [Platform support and verification matrix →](docs/platforms.md)

## 🛡️ Review before anything changes

Each connection has its own folder rules. Choose **Off**, **Ask every time** or **Allow** for each available action. For a first edit, set **Modify** to **Ask every time**. Open **Approvals** to compare the current text with the proposed change.

### ⏱️ Work without repeated approvals

- **For one session**, go to **Connections → Trusted session**. Check the tools and folders you need, then choose 15 minutes, one hour, eight hours or until sharing pauses. Only actions set to **Ask every time** appear here.
- **For ongoing access**, open **Edit access**, choose **Allow** for the specific tools, review the changes and confirm automatic access. The Full access preset keeps sensitive tools on **Ask every time**.
- **To stop**, choose **End session** for that connection or **Pause sharing** for all connections. Temporary trust applies to every sign-in using the same saved connection. It never enables an action set to Off. Bulk file operations still require one review per batch.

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
