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

## Release preparation

Build on the target OS where possible. Linux packaging may need `ar` and `libcrypt.so.1`; cross-building Windows installers may require Wine. Verify native installation, restore from Trash, and removal before claiming platform support. Use trusted signing credentials for distribution and notarize macOS builds.

Keep generated packages in GitHub Releases, not in source control. Verify the version, checksums, bundled licenses, homepage and package maintainer metadata. Enable GitHub private vulnerability reporting before accepting reports.
