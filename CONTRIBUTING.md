# Contributing to PC Use

Start with the [development setup](README.md#development). Use disposable profiles and files. Describe the behavior you changed, why, and how you tested it. Include a regression test for permission or authentication changes.

## Cross-platform checklist

Apply this checklist to every change, including fixes to existing features. Review the environments affected by the change and record any gaps in the pull request.

1. **Define the shared behavior.** Describe what the user can do and what permissions it requires. Use the same rules in the desktop UI, MCP server, background tasks and headless tools wherever the feature is available.
2. **Check the environment.** Consider Linux distributions across Debian, Fedora, Arch, openSUSE, NixOS and other families, plus Windows and macOS. For Linux desktop work, check Wayland and X11 across GNOME, KDE and other compositors. For server work, include a machine without a graphical session. Consider CPU architecture, filesystem semantics, shells and installed tools where relevant.
3. **Handle missing capabilities.** Detect the specific dependency or permission at runtime. Give actionable guidance for the current system. Keep unrelated features working. Never silently weaken sandboxing, authentication, folder boundaries or approval rules.
4. **Test the affected paths.** Cover success, unavailable dependencies, denied access and safe recovery. Use fixtures for platform-specific logic and native runs for OS integration. Check packaged behavior when dependencies, installers, startup or updates change.
5. **State the evidence.** List the OS, architecture and relevant desktop or runtime actually tested. Distinguish simulated tests, native tests and unverified targets. Update the user-facing feature guide when support changes.

### Current verification coverage

[Push and pull request checks](.github/workflows/checks.yml) are configured to run unit, Go, and portability checks on Ubuntu x64, Windows x64, and macOS Apple Silicon, plus `--network=none` Linux userland smoke tests in Alpine, Fedora, and Arch Linux containers. The [release workflow](.github/workflows/release.yml) builds and exercises packaged desktop apps on Ubuntu x64 (under Xvfb X11), Windows x64, and macOS Apple Silicon. A configured CI job is not proof of support until it has passed on the target environment; other distributions, native Wayland sessions, additional architectures, and mobile platforms remain unverified until separately tested. See [docs/platforms.md](docs/platforms.md) for the platform matrix and [docs/feature-preview.md](docs/feature-preview.md) for feature limits.

## Code map

The desktop starts in [main.cjs](main.cjs). [preload.cjs](preload.cjs) connects it to the [interface](ui/). The standalone commands stay at the repository root so existing launch configurations keep working.

| Folder | What lives here |
| --- | --- |
| [Core](src/core/) | Permissions, approvals, credential handling and emergency stop |
| [Connectivity](src/connectivity/) | MCP server, OAuth, tunnels, relay and device connections |
| [Desktop](src/desktop/) | Browser, keyboard, mouse, window access and system readings |
| [Files](src/files/) | File operations and search using the [Go helper](helper/) |
| [Execution](src/execution/) | Terminal sessions, developer commands, sandboxing and checkpoints |
| [Automation](src/automation/) | Schedules, triggers and workflows |
| [Integrations](src/integrations/) | External MCP servers, plugins, registry and skills |
| [Tools](tools/) | Builds, pinned downloads and developer utilities |
| [Tests](test/) | Unit, integration, desktop and package checks |

## Checks

```sh
npm test
npm run test:live
go vet ./...
go mod verify
npm audit
```

Run the desktop and browser suites for UI or pairing changes. On Linux, to exercise the real native picker, use an isolated display with Xvfb, xdotool and D-Bus:

```sh
XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_TYPE=x11 WAYLAND_DISPLAY='' FP_NATIVE=1 \
  xvfb-run -a -s '-screen 0 1440x1080x24' dbus-run-session -- npm run test:desktop
```

Set `FP_PACKED` to the absolute unpacked executable to test a packaged build. Do not run `test:web` on shared CI: it creates a public tunnel.

## Commit versions

Enable automatic patch bumps once per clone with `git config --local core.hooksPath .githooks`. Check for existing custom hooks before switching. Each ordinary local commit increments the patch from HEAD and includes the new version in both npm manifests. For example, 0.5.1 becomes 0.5.2. Stage or stash any pending manifest edits first. GitHub web edits and clones without the hook skip this step. A commit does not create a release tag.

## Release preparation

Build on the target OS where possible. Linux packaging may need `ar` and `libcrypt.so.1`; cross-building Windows installers may require Wine. Verify native installation, restore from Trash, and removal before claiming platform support. Use trusted signing credentials for distribution and notarize macOS builds.

Keep generated packages in GitHub Releases, not in source control. Verify the version, checksums, bundled licenses, homepage and package maintainer metadata. Enable GitHub private vulnerability reporting before accepting reports.

## Desktop development shortcuts

| Command | What it runs |
| --- | --- |
| `npm run test:live` | Loopback HTTP, HTTPS proxy and simulated tunnel tests. Requires OpenSSL. |
| `npm run test:browser` | Pairing in Google Chrome. |
| `npm run test:desktop` | Electron with an isolated profile and two MCP clients. Requires a display. |
| `npm run test:web` | A **public** temporary tunnel with a disposable read-only file. Run only when you intend to expose the fixture. |
| `npm run dist` | Native installers in `dist/`. |
| `npm run dist:win` / `npm run dist:mac` | Windows x64 installer or macOS Apple Silicon ZIP. |

The packaged app includes [Lucide icons](ui/LUCIDE-LICENSE), [Aura assets](ui/AURA-LICENSE) and [cloudflared](https://github.com/cloudflare/cloudflared/blob/2026.12.2/LICENSE).
