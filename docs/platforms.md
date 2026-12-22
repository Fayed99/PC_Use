# Platform support and verification matrix

This document records the honest platform support, runtime limitations, and CI configuration for PC Use across operating systems, Linux distributions, display sessions, headless servers, and mobile platforms. Inside the desktop app, open **System → Feature compatibility report** to inspect what is actually available on your machine at runtime.

> [!NOTE]
> **Configured CI vs. verified runs:** Listing a target under `checks.yml` below means the workflow is configured to run there on push and pull request; it does **not** constitute a blanket support claim or proof of passing runs on that OS or distro until actual CI results are observed. Check the latest [Checks](https://github.com/Fayed99/PC_Use/actions/workflows/checks.yml) and [Release](https://github.com/Fayed99/PC_Use/actions/workflows/release.yml) runs for current pass/fail evidence.

## Verification tiers

| Label | Meaning |
| --- | --- |
| **CI Native (configured)** | Configured to run on a native GitHub-hosted runner in [checks.yml](../.github/workflows/checks.yml) (push/PR) and/or [release.yml](../.github/workflows/release.yml) (tags and `validation/**`). Check recent workflow runs for actual pass evidence. |
| **CI Container (configured)** | Configured in [checks.yml](../.github/workflows/checks.yml) inside an isolated, `--network=none` non-Ubuntu Linux container image using the static `CGO_ENABLED=0` Go helper. |
| **Simulated** | Logic, permission denial, and fallback paths verified with deterministic mocks/fixtures in `node --test`, not against a live OS compositor or hardware device. |
| **Unverified** | Implementation exists or is expected to work, but no automated CI run currently exercises that target. |
| **Unsupported** | Not implemented on this platform; PC Use blocks the action and explains why rather than weakening boundaries. |

## Environments configured in CI

| Target | Routine PR/Push (`checks.yml`) | Release / Validation (`release.yml`) |
| --- | --- | --- |
| **Linux — Ubuntu x64** | `go vet`, `go test`, `npm test` (including `test/platform.test.cjs`, `test/capabilities.test.cjs`), `npm run test:live` | Same + `AppImage`, `.deb`, `.pacman` build, `test/package.cjs`, packaged `test/desktop.cjs` under Xvfb (X11) |
| **Linux — Alpine (musl / BusyBox x64)** | Container smoke (`--network=none`): static Go helper, `platform`, `capabilities`, `files`, `tasks`, `system` tests | — |
| **Linux — Fedora (RPM / glibc x64)** | Container smoke (`--network=none`): static Go helper, `platform`, `capabilities`, `files`, `tasks`, `system` tests | — |
| **Linux — Arch Linux (pacman / glibc x64)** | Container smoke (`--network=none`): static Go helper, `platform`, `capabilities`, `files`, `tasks`, `system` tests | — |
| **Linux — openSUSE / NixOS / ARM64** | Unverified | Unverified |
| **Linux — Native Wayland session** | Simulated (`src/desktop/desktop.cjs`, `src/desktop/input.cjs`) | Unverified (CI desktop run uses Xvfb X11) |
| **Windows — x64 (`windows-latest`)** | `go vet`, `go test`, `npm test`, `test/tunnel.cjs` | Same + NSIS `.exe` build, `test/package.cjs`, packaged `test/desktop.cjs` |
| **macOS — Apple Silicon (`macos-latest`)** | `go vet`, `go test`, `npm test`, `npm run test:live` | Same + `.dmg` / `.zip` build, `test/package.cjs`, packaged `test/desktop.cjs` |
| **macOS — Intel x64 / Windows ARM64** | Unverified | Unverified |
| **Headless Linux / macOS / Windows (stdio)** | CI Native + CI Container (`headless.cjs` in `test/platform.test.cjs`) | — |
| **Mobile (iOS / Android)** | Unsupported (no native app; remote MCP clients on mobile can only connect over HTTPS to a desktop host) | Unsupported |

## Feature coverage matrix

| Feature / Module | Linux X11 | Linux Wayland | Windows x64 | macOS arm64 | Headless (stdio) | Mobile |
| --- | --- | --- | --- | --- | --- | --- |
| **Rooted file ops, search, archives, insights** (`src/files/files.cjs`, `helper/`) | CI Native + CI Container | CI Native + CI Container | CI Native | CI Native | CI Native + CI Container (read-only subset) | Unsupported |
| **Native Trash (`delete`)** | CI Native (XDG Trash on Ubuntu/containers; Electron `trashItem` in GUI) | Unverified GUI / CI Native XDG | CI Native (Electron `trashItem` / fallback) | CI Native (Electron `trashItem`) | Not exposed (read-only) | Unsupported |
| **MCP HTTP + OAuth + Quick Tunnel** (`src/connectivity/server.cjs`, `src/connectivity/tunnel.cjs`) | CI Native (`test:live`) | Same as X11 | CI Native (unit + `src/connectivity/tunnel.cjs`) | CI Native (`test:live`) | Not used (stdio only; no HTTP listener) | Remote MCP client only |
| **Electron Desktop UI & Approvals** (`main.cjs`, `ui/`) | CI Native (Xvfb in `release.yml`, `linkedom` in `checks.yml`) | Unverified live compositor | CI Native (`release.yml`) | CI Native (`release.yml`) | Unsupported (no GUI) | Unsupported |
| **Terminal sessions** (`src/execution/tasks.cjs`) | CI Native + CI Container (`sh`/`bash`/`zsh`) | Same as X11 | CI Native (`cmd`/`powershell`) | CI Native (`sh`/`bash`/`zsh`) | Not exposed | Unsupported |
| **Process sandbox (`sandbox: true`)** (`src/execution/tasks.cjs`) | Requires `/usr/bin/bwrap` (Bubblewrap); blocks cleanly if missing | Same as X11 | Unsupported (blocks cleanly; no fallback) | Unsupported (blocks cleanly; no fallback) | Not exposed | Unsupported |
| **Developer fixed commands** (`src/execution/developer.cjs`) | CI Native (tool-dependent: `git`, `ss`, `ip`, `systemctl`, `dpkg`/`rpm`/`pacman`) | Same as X11 | CI Native (`tasklist`, `sc.exe`, `netstat`, `ipconfig`, `winget`, `wevtutil`) | CI Native (`launchctl`, `lsof`, `ifconfig`, `system_profiler`, `log`) | Not exposed | Unsupported |
| **Scheduled & event automations** (`src/automation/automation.cjs`) | CI Native (in-memory) | CI Native (in-memory) | CI Native (in-memory) | CI Native (in-memory) | Not exposed | Unsupported |
| **Isolated visible browser** (`src/desktop/browser.cjs`) | Simulated (`checks.yml`); requires Electron GUI | Simulated; requires Electron GUI | Simulated; requires Electron GUI | Simulated; requires Electron GUI | Unsupported (blocks cleanly without Electron) | Unsupported |
| **Desktop capture & clipboard** (`src/desktop/desktop.cjs`) | Simulated (`checks.yml`); requires Electron GUI | Simulated; subject to XDG Desktop Portal consent | Simulated; requires Electron GUI | Simulated; requires macOS Screen Recording permission | Unsupported (blocks cleanly without Electron) | Unsupported |
| **OCR (`src/desktop/desktop.cjs`)** | Simulated; requires `tesseract` on `PATH` | Same as X11 | Simulated; requires `tesseract` on `PATH` | Simulated; requires `tesseract` on `PATH` | Unsupported | Unsupported |
| **Emergency stop shortcut** | Electron global shortcut, tested on virtual X11 | Depends on desktop shortcut support, unverified | Registration unverified | Registration unverified | Unsupported | Unsupported |
| **Selected app control** | GTK test under Xvfb with AT-SPI | AT-SPI, unverified live | UI Automation, native verification pending | Accessibility, native verification pending | Unsupported | Unsupported |
| **System-wide input & window control** (`src/desktop/input.cjs`) | Simulated (`xdotool` required) | Simulated (`wtype` / `ydotool` + `hyprctl` / `swaymsg` for supported compositors) | Unsupported (blocks cleanly) | Unsupported (blocks cleanly) | Unsupported (blocks cleanly without display) | Unsupported |
| **System telemetry** (`src/desktop/system.cjs`) | CI Native + CI Container (`/proc`, sysfs, `nvidia-smi`/`lspci`) | Same as X11 | CI Native (PowerShell / WMI / `os`) | CI Native (`pmset`, `system_profiler`, `os`) | CI Native + CI Container (unavailable fields return `null`) | Unsupported |

## Known limitations and boundaries

1. **Linux Wayland vs X11**:
   - Electron desktop tests in CI run under `xvfb-run` (X11). Native Wayland compositors (GNOME Mutter, KDE KWin, Hyprland, Sway) are **not** exercised live in CI.
   - Screen capture on Wayland depends on `xdg-desktop-portal` user consent; denial fails cleanly without fallback.
   - Desktop input on Wayland relies on external utilities (`wtype`, `ydotool` with `ydotoold` permissions, and `hyprctl` or `swaymsg` for window listing/focus/close). Compositors without those interfaces (such as GNOME/KDE without compatible helpers) report an explicit error.
2. **Windows and macOS**:
   - Global input in `src/desktop/input.cjs` is Linux-only. The separate selected-app adapters use AT-SPI, Windows UI Automation or macOS Accessibility. See [requirements](feature-preview.md#selected-running-apps).
   - `sandbox: true` in `src/execution/tasks.cjs` uses Linux Bubblewrap (`/usr/bin/bwrap`) and explicitly blocks on Windows and macOS (never silently falling back to unsandboxed execution).
   - macOS screen capture requires Screen Recording permission in **System Settings → Privacy & Security**.
   - Routine Windows CI skips `npm run test:live` (which shells out to `openssl` for a local TLS fixture) and runs `test/tunnel.cjs` instead; full packaged desktop verification runs in `release.yml`.
3. **Headless / server environments**:
   - `node headless.cjs /absolute/path/to/shared-folder` exposes **read-only** file and insight tools over MCP stdio, opens no HTTP port, and has no interactive desktop approval UI. Authentication relies on the OS user or SSH session.
   - GUI-dependent modules (`src/desktop/browser.cjs`, `src/desktop/desktop.cjs`, `src/desktop/input.cjs`) require an Electron/graphical session and fail cleanly with descriptive errors when invoked headless.
   - Containerized non-Ubuntu Linux checks (`alpine`, `fedora`, `archlinux`) verify the static Go helper, POSIX shell execution, headless MCP stdio, and telemetry fallbacks, not graphical desktop packages or installers.
4. **Mobile (iOS / Android)**:
   - There is no native PC Use app for iOS or Android. Mobile AI apps can connect as remote MCP clients only when a desktop PC Use host is running and exposed over HTTPS (Quick Tunnel or owner-managed permanent HTTPS origin).
5. **No live remote access or publishing in routine CI**:
   - `checks.yml` runs with `permissions: contents: read`, skips Electron binary downloads (`npm ci --ignore-scripts`), never downloads `cloudflared`, never starts a public tunnel (`test:web`), and never publishes artifacts or releases.

## Linux desktop launches

Use the MCP `input` tool with your workspace ID and `action: "launch"`. For example, to open a web page in the desktop browser, send

```json
{"workspace":"<workspace ID>","action":"launch","app":"browser","url":"https://example.org/"}
```

- Use `firefox` to request Firefox specifically. Only `browser` and `firefox` accept HTTP or HTTPS URLs without embedded credentials. The browser can use your signed-in profile. Keep sensitive URLs out of requests.
- Use `files`, `editor` or `media` for a supported installed app. The launcher also accepts `terminal`, `calculator` and `settings`. It takes no arbitrary command-line options or file paths.
- **Permissions** — Launching requires system-wide **Mouse, keyboard and apps** access and a native command environment. Use **Ask every time**. Selected running apps cannot launch new applications. A launch can outlive the request and remain open after sharing stops.
- **Terminal shortcuts** — Standalone commands such as `firefox`, `thunar`, `code`, `mpv` and `xdg-open 'https://example.org/'` also require their original command or terminal permission. A terminal launch returns a completed receipt. Custom environments, compound shell scripts, interactive shell input, workflows and sandboxed commands do not get automatic desktop access.
- **Troubleshooting** — Sign in to one local graphical desktop as the user running PC Use. The launcher verifies the session with logind where available and checks the display sockets. Without logind, start PC Use from the desktop so it inherits the session. For web links it tries xdg-open, GIO and installed browsers. Check Activity for the request outcome and the app log for `[desktop launch]` messages. A successful dispatch does not guarantee that an application rendered a window.

Local verification on Arch-based Omarchy covered Firefox, Thunar, VS Code and mpv on X11 (Xvfb) and Wayland (Sway), plus mpv on Hyprland. GNOME, KDE Plasma, Xfce and Cinnamon session environments are simulated in unit tests.
