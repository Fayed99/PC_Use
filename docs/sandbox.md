# Per-connection command environments

Choose **Connections → Edit access → Command environment** for each saved connection. Agents cannot disable or weaken the owner's chosen policy.

## Modes

| Mode | Network | Workspace | Persistence |
| --- | --- | --- | --- |
| `native` (default) | Host | Shared folder (legacy permissions) | Direct host changes |
| `restricted` | Offline (`none`) | Filtered temporary copy | Discarded on end |
| `development` | Bridge network | Filtered temporary copy | Discarded on end |
| `disposable` | Offline (`none`) | Empty temporary workspace | Discarded on end |

All changes made inside `restricted`, `development` or `disposable` workspaces are discarded when the command or session ends.

## Backends and limits

| Backend | Platform & modes | Image & user | Enforceable limits |
| --- | --- | --- | --- |
| **Bubblewrap** (`bubblewrap`) | Linux only; `restricted` and `disposable` (offline only, no `development`) | Host read-only system binaries; no image | Working `tmpfs` (`storageMB`) only; CPU, memory and PIDs are rejected because Bubblewrap cannot enforce them |
| **Docker / Podman** (`docker`, `podman`) | Local Linux container runtime; `restricted`, `development` and `disposable` | Preloaded trusted local image with `/bin/sh` and `cp`; runs as non-root UID `65532` | CPU (`cpus`), memory (`memoryMB`), PIDs (`pids`) and working `tmpfs` (`storageMB`) |

## Scope

Non-native command environments apply to:

- `execute_command`
- Scheduled command runs
- Workflow command steps
- Terminal sessions (`terminal_start`)
- `developer` tasks

Unrelated tools (such as file tools, browser automation and desktop tools) and remote devices are unaffected.

## Environment and source filtering

- Host environment variables and credentials are not passed automatically; loader and credential variable names are rejected.
- Temporary workspace copies exclude helper-protected paths and common secret files such as `.env`, `.key` and `.pem`.
- Source filtering is best-effort and does not guarantee detection of custom, renamed or embedded secrets.

## Owner manual snapshots

Before or after sandboxed work, the owner can take and review manual snapshots in **Recovery**:

- Text files only, up to **2 MiB** total per checkpoint.
- Up to **8** snapshots are kept in memory until PC Use restarts.
- Review and restore apply to modified **existing** files only.
- Restore checks the current file version and blocks on version conflicts so newer host edits are not overwritten.

## Limitations

- Non-native sandboxes require a folder workspace; whole-computer access is rejected.
- Only `sh` and `bash` shells are allowed in non-native modes.
- Bubblewrap requires Linux and cannot run `development` mode or enforce CPU, memory or PID limits.
- Container modes require a local Linux Docker or Podman runtime and a preloaded trusted local image; remote image pulls are not performed automatically.
- `development` mode permits bridge networking and is rejected when a caller requires offline `sandbox: true`.
- Snapshots are in-memory only, do not track binary or newly created files, and are lost on restart.
- The sandbox isolates commands. Other grants such as file writes, device jobs and desktop control can still affect the host. Use a dedicated folder without credentials and enable only the tools you need.
