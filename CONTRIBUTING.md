# Contributing to PC Use

Start with the [development setup](README.md#development). Use disposable profiles and files. Describe the behavior you changed, why, and how you tested it. Include a regression test for permission or authentication changes.

## Code map

- `main.cjs`, `preload.cjs`, `ui/`: Electron lifecycle, native picker, IPC and desktop controls.
- `control.cjs`: grants, approvals, cancellation and activity.
- `server.cjs`, `tunnel.cjs`: MCP, OAuth, public discovery and Quick Tunnel lifecycle.
- `files.cjs`, `helper/`: rooted filesystem access, version checks and Trash.
- `prepare-tunnel.cjs`, `build.cjs`, `test/package.cjs`: pinned downloads, Go builds and package checks.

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
