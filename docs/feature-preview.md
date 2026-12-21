# PC Use desktop preview

The preview runs locally. Launch the AppImage or run `npm start` after building the helper. Sharing starts paused. Select a dedicated folder and edit one connection at a time. Existing connections keep new permissions off. Use **Set time limit** under Connections to turn off access automatically after 15 minutes, one hour or eight hours. Expiry clears active sessions and permissions. To grant access again, edit the connection.

## File tools at a glance

Call `workspaces` first. Use the returned workspace ID and a relative path. A dot selects the workspace root. For requests that return a pending ID, wait for desktop approval and collect the result once with `approval_result`. Requests expire after two minutes.

| MCP tools | What they do |
| --- | --- |
| `browse`, `search` | List up to 100 entries per page. Content search also needs Read text. |
| `read`, `version` | Read UTF-8 text with its version or get a version for an authorized change. |
| `read_image`, `read_binary` | Retrieve images or base64 file chunks. Use offset and length for larger files. |
| `extract_document` | Extract text from PDF, DOCX, ODT, XLSX, PPTX, HTML, RTF and plain text. |
| `create`, `write`, `modify` | Create a file or folder, replace text, or change one unique passage. Existing files require the current version. |
| `copy_file`, `move_file`, `rename_file` | Copy, move or rename without overwriting the destination. Both workspaces need permission for cross-workspace operations. |
| `delete` | Move a supported text file to Trash using its current version. |

## How to try the new tools

| Goal | Steps and limits |
| --- | --- |
| Follow a command | Enable Terminal sessions. Request `terminal_start` with a command and workspace ID. Use the returned session ID, or collect it with `approval_result` if prompted. Use `terminal_read` with the previous cursor and up to 5,000 ms of waiting. The server retains the last 262,144 UTF-16 code units of combined output. |
| Send input | Start a shell such as `sh` as the command and send lines with `terminal_input`. Launch and input use the same Terminal sessions rule. Set `eof` to close stdin. Sessions use pipes. Programs that require a PTY or interactive screen may fail. |
| Stop work | Use `terminal_list`, `terminal_cancel` or **System & tasks → Stop**. Eight simultaneous sessions and 32 retained records are allowed. Sessions default to an hour and can run up to 24 hours while PC Use is open. **Pause sharing** stops tracked sessions, destroys browser windows and clears schedules. Detached subprocesses can survive termination. |
| Isolate a connection | Use [command environments and checkpoints](sandbox.md) to enforce offline or development containers and disposable filesystems across commands, terminal sessions and scheduled jobs. |
| Legacy isolation on native connections | Set `sandbox` to true on Linux with Bubblewrap installed. The selected working directory is writable at `/work`, system binaries and libraries are readable, networking is isolated and the home directory is temporary. There is no fallback to unsandboxed execution. Commands can still modify all files in that directory, including sensitive files. |
| Inspect a project | `developer` exposes fixed CLI commands from [developer.cjs](../developer.cjs). It follows Run commands permissions. Tools must be installed and configured. Project scripts and builds run with your account’s privileges. For development servers use a terminal session. |
| Run a workflow | [Review a fixed sequence](workflows.md) of isolated browser actions, commands and file operations. Choose timers, PC Use file events or signed webhooks. Saved jobs require owner authorization after restart. |
| Schedule an approval | Enable Scheduled requests and Run commands. Use `schedule` with exactly one of `delaySeconds`, `intervalSeconds` or `event`. Intervals start at 60 seconds. The events file_created, file_updated and file_moved cover individual PC Use operations in the same grant. Each run checks both permissions and prompts if either is set to Ask. List or cancel through `schedule_list`, `schedule_cancel` or System & tasks. Schedules are in memory and limited to 100 firings or about a day. |
| Search | [Local search](search.md) filters paths, size, date and extension. Semantic search ranks up to 512 candidates per page using filenames, BM25 and related terms. It requires Read and samples the first 32 KiB of UTF-8 files up to 256 KiB. |
| Inspect and monitor | `metadata` reports file details. `duplicates` compares SHA-256 digests within a bounded scan. Repeated `snapshot` calls compare names, sizes and modification times for up to 3,000 entries. A first call creates a baseline. Incomplete scans leave the baseline alone. The last 16 baselines are kept across connections. |
| Change multiple files | `bulk_files` supports 1–32 copies, moves or renames in one workspace and checks each permission. Review the full list. Operations run in order and stop on failure. Completed steps remain. |
| Transfer and archive | `upload_binary` creates new files up to 4 MiB or the configured binary limit, whichever is lower. Downloads use `read_binary` with offsets. `compress_zip` and `extract_zip` create new destinations with a default limit of 10,000 entries and 256 MiB of uncompressed data. |
| Recover an edit | In **Activity → Undo text edits**, restore a previous text version. Up to 100 write or modify operations fit in a 32 MiB combined before-and-after budget. Older entries are evicted and oversized edits are skipped. Closing the app loses history. Current text must match the edited version. This does not back up terminal changes, deletions, archives or bulk moves. |
| Browse | `browser` manages separate visible Electron windows per grant and workspace. Actions include list, open, navigate, inspect, click, fill, submit, screenshot, network, console and close. HTTP and HTTPS including localhost are supported. Downloads and web permissions are denied. This default session is isolated. See [shared browser tabs](#shared-browser-tabs) for optional signed-in access. |
| Desktop | `desktop` supports monitors, screenshot, ocr, clipboard_read and clipboard_write. OCR needs Tesseract. Screen capture depends on system permissions and the Wayland portal. `input` uses Linux utilities such as xdotool on X11, wtype and ydotool on Wayland, and hyprctl or swaymsg for supported compositors. Launch aliases include browser, terminal, files, editor, calculator and settings. Desktop input and screen access use independent permissions. |
| Monitor | **System & tasks** displays CPU, RAM, disk, battery, GPU names and uptime where available. **Activity** filters by connection, workspace, path, action and result. |

## Selected running apps

The connection owner chooses running instances under **File access → Desktop input scope**. Installed names are informational. Empty selections deny desktop input. Selection is shared across the connection’s workspaces. A folder’s input permission still applies. Changing access ends temporary trust and cancels pending requests.

For an authorized workspace, call the MCP `input` tool with `action: "windows"`. In restricted mode the result contains only approved running apps. Use an app’s `id` as `appId` with `action: "inspect"` to obtain accessible control labels, roles and IDs. For `click` or `type`, include `appId` and `elementId`. Type replaces the field contents with `text` (up to 1,024 UTF-16 code units). Refresh controls after changes. Missing targets, unsupported controls, raw coordinates, shortcuts, launch, focus and close requests are rejected. PC Use never retries a restricted action as global input.

- Linux requires Python 3, PyGObject, the AT-SPI 2 bindings and a working accessibility bus. Some applications do not expose controls. This path is independent of xdotool and ydotool.
- Windows uses UI Automation through Windows PowerShell. Local policy must allow the bundled script. Only accessible, visible controls in the same process are eligible.
- macOS uses the Accessibility API. The helper needs OS permission and a unique accessible identifier for the control. Building from source on macOS requires Swift.
- Global mode remains Linux-only. Super and Alt chords and the emergency chord are blocked. Custom shortcuts can still fire. Use selected apps for restricted input.

## Headless access

After `npm ci` and `npm run build` on the host, use `node headless.cjs /absolute/path/to/shared-folder` as an MCP standard I/O command. An SSH client can run this command on a VPS. Access follows the OS or SSH account. The process exposes only read operations for the selected folder, starts no HTTP listener and has no desktop approval prompt. Give this command only to a trusted MCP client.

## Scope still open

- Terminal output is cursor-based. Full PTY emulation, push streaming and persistence across restarts remain open.
- File uploads are bounded. Resumable transfers, general recursive copy, durable version storage and transaction-wide rollback remain open.
- Continuous screen recording and streaming, whole-profile browsing, unrestricted browser file transfer and native Windows or macOS input remain open.
- Developer commands cover common CLI tasks. Full database, service, package, GitHub and container administration, a dedicated API client and continuous GPU telemetry remain open.
- The [optional SSH coordinator](devices.md) selects registered devices, checks health, reconnects, runs named jobs and relays new files up to 4 MiB. A [self-hosted relay](relay.md) supports one desktop per hostname. A managed relay, mobile app, direct peer-to-peer streaming and automatic NAT traversal remain open.
- The [local plugin SDK](plugins.md) supports read-only JSON shortcuts. [MCP aggregation](mcp-servers.md) supports session-only local and public HTTPS servers. [Registry discovery](registry.md) lets you inspect third-party listings without installing them. The [skills manager](skills.md) reviews SKILL.md files offline, stores private copies and shares selected instructions per connection. The app does not yet include a public marketplace, a visual tool builder, separate public developer API, unattended startup or automatic installation of updates.
- System-wide resource quotas, universal secret filtering, tamper-resistant audit storage, a standalone notification center and native-device dashboards remain open.

## Shared browser tabs

The optional extension shares one HTTP(S) tab per profile and one per saved connection. It needs no permanent website permissions. A browser worker restart or loss of the local connection ends access. Pair again manually. Internal browser pages and private tabs are unsupported.

Use the same workspace and `target: "shared"` for every request. Start with `action: "list"` to get an opaque tab identifier. Add `tab` for subsequent requests.

| Action | Behavior |
| --- | --- |
| `inspect`, `network` | Read top-level page text and controls or resource timing entries with query strings and fragments removed. No console, headers or bodies. |
| `click`, `fill`, `submit` | Supply a CSS `selector` and, for fill, a `value`. These actions can change account data. |
| `navigate` | Supply an absolute `url` with the same scheme, host and port. |
| `screenshot` | Bring the tab to the foreground first. The visible viewport may contain sensitive information. |
| `upload` | Supply a file input selector, plain `filename` and base64 `data`. The page can immediately transmit the selected file. |
| `download` | Select a same-origin link. Returns a suggested filename and base64 data. Redirects are blocked. |

Transfers are limited to 4 MiB each. Neither transfer action reads or writes a local path. Browser page scripts can still trigger navigation, contact other sites or open windows. Additional tabs are never granted automatically. The Chromium integration test uses a disposable profile and a local authenticated fixture. Run `npm run extension`, then `node --test test/extension-live.cjs` with a display, port 47664 free and a compatible Chromium executable specified by `PC_CHROMIUM`.
