# Coordinate multiple computers

One coordinator connects to up to 32 workers with OpenSSH. Each worker has one shared folder, a permission list and optional named jobs. The agent receives device IDs and job names. SSH configuration and private keys stay on the owner’s side.

```text
Assistant → PC Use desktop or stdio coordinator
                 ├── encrypted SSH → build worker
                 └── encrypted SSH → review worker
```

This is an opt-in setup for machines reachable over SSH. PC Use does not open a public listener, install an SSH server or configure your router. Use an existing private network or a secure SSH route. The coordinator needs the OpenSSH client on PATH. The desktop package includes the coordinator. Each worker and the standalone coordinator run from a source checkout with Node.js, installed dependencies and the native file helper. In that checkout, run `npm ci --ignore-scripts` and `npm run build` with the project’s build prerequisites.

## 1. Define each worker’s policy

Use a dedicated, unprivileged OS account. Keep the checkout, SSH files and policy **outside the shared folder** and protected against modifications by agents and jobs. Use owner-only file permissions such as 0600 on Unix, or equivalent Windows ACLs. Use absolute native paths. Save the build policy in `/srv/pc-use-private/build.json`.

```json
{
  "id": "build",
  "root": "/srv/build-reports",
  "permissions": ["health", "browse", "read", "read_binary"],
  "jobs": [
    {"name":"check","command":"./check.sh","cwd":".","timeoutMs":60000,"sandbox":true}
  ]
}
```

The example assumes a trusted, reviewed check.sh already exists in that folder. With `sandbox: true`, Linux and working Bubblewrap are required. Unsupported systems reject that job. With `sandbox: false` the command has the OS account’s access. No job arguments come from the agent. stdout and stderr are withheld. A trusted command can still execute changed scripts or dependencies. Prefer read-only transfers and empty job lists for sensitive systems.

Give the review worker a separate policy.

```json
{
  "id": "review",
  "root": "/srv/incoming",
  "permissions": ["health", "upload_binary"],
  "jobs": []
}
```

`health` shares OS, architecture, logical CPU count, RAM, uptime and one-minute load where available. `browse` and `read` allow directory listings and text reads. `read_binary` permits file export. `upload_binary` permits creation of new files. An empty permission list still allows discovery of the worker ID and its job names. Each job has its own explicit authorization in the local policy.

## 2. Pair with restricted SSH keys

Use a distinct key for each worker. Verify each server’s host key fingerprint through a separate trusted channel and add the verified key to the coordinator’s OpenSSH known hosts. Unknown or changed host keys fail closed. Do not disable host key checking.

On each worker, restrict its dedicated public key to the worker process. For OpenSSH on Unix the authorized_keys entry is a single line like this, using your absolute paths and actual public key.

```text
restrict,command="/usr/bin/node /opt/PC-Use/devices.cjs serve /srv/pc-use-private/build.json" ssh-ed25519 REPLACE_WITH_PUBLIC_KEY
```

Use the review policy on the other machine. The client requests the fixed command `pc-use-device`. The forced command runs PC Use instead of an interactive shell. Disable forwarding and PTYs for this account. Verify the forced command restrictions on the target SSH server before enabling access. If equivalent restrictions are unavailable, leave that device disconnected. No private key belongs on the worker’s authorized_keys line.

On the coordinator, create a dedicated trusted SSH configuration such as `/home/owner/.ssh/pc-use/config`. These examples assume private identities are held by the local SSH agent and the IdentityFile paths refer to their public keys. A protected local identity file also works. The coordinator requires noninteractive authentication and never forwards the SSH agent.

```sshconfig
Host build-box
    HostName build.example.net
    User pcbuild
    IdentityFile ~/.ssh/build_device.pub

Host review-box
    HostName review.example.net
    User pcreview
    IdentityFile ~/.ssh/review_device.pub
```

Treat SSH config as executable configuration. Only use files you control. Avoid untrusted includes, proxy commands and agent-writable directories. The SSH client uses this configuration as its explicit `-F` file.

## 3. Register routes and workflows

For the desktop, put the registry at `~/.ssh/pc-use/registry.json` on the coordinator. Replace the absolute config path.

```json
{
  "config": "/home/owner/.ssh/pc-use/config",
  "devices": [
    {"id":"build","alias":"build-box"},
    {"id":"review","alias":"review-box"}
  ],
  "transfers": [{"from":"build","to":"review"}],
  "workflows": [{
    "name": "send-report",
    "stages": [
      [{"kind":"job","device":"build","job":"check"}],
      [{"kind":"transfer","from":"build","to":"review","path":"report.txt","destination":"report.txt"}]
    ]
  }]
}
```

The registry authorizes directional transfers between the named folders. A workflow is a convenience sequence. Agents can also invoke each permitted job and transfer separately. Do not rely on workflow order as an access control. If a job must verify an artifact or require a deployment approval, enforce that on the worker.

## 4. Connect an assistant

**Desktop** — Resume sharing, open **Connections → Share devices** on a dedicated connection, review the registry and grant access for up to one hour. Refresh the assistant’s MCP tools if needed. The first sign-in to use a device tool binds the grant. Every job permitted by the workers can run without further desktop prompts. Each device reports online or offline when polled. The button appears only when the registry exists.

**Headless** — Configure your trusted local MCP client to launch `node /opt/PC-Use/devices.cjs coordinate /absolute/path/to/registry.json` over stdio. This grants the launching client the full registry for the process lifetime. Use separate registries and keys for differently trusted clients. The original read-only `headless.cjs` remains separate.

| Tool | Arguments |
| --- | --- |
| `devices` | None. Returns current health, permissions, jobs, routes and workflow names. |
| `device_browse`, `device_read` | `device` and relative `path`. Use `.` to browse the root. |
| `device_job` | `device` and `job`. |
| `device_parallel` | `tasks` array with up to four distinct device and job pairs. |
| `device_transfer` | `from`, `to`, `path`, `destination`. |
| `device_workflow` | `name` from the registry. |

Steps in a stage run concurrently. Further stages stop on failure. Completed effects remain. Each plan is limited to 16 stages, four tasks per stage and 32 tasks total. Transfers relay up to 4 MiB through coordinator memory, check the source digest and byte count, and refuse overwrites. The destination must have an existing parent folder. Jobs have a two-minute maximum timeout. Health polling runs approximately every 30 seconds and retries disconnected SSH links. A failed operation is never automatically replayed. Check the remote result before retrying after a lost connection.

## 5. Stop or revoke

- **Disconnect** blocks one device until a fresh desktop grant. **Stop devices**, pause sharing, revoke the connection or quit PC Use to end the desktop grant. Stop a standalone coordinator by closing its stdio session.
- On a worker, run `node devices.cjs stop /absolute/path/to/policy.json`. This creates a persistent pause marker. Existing sessions check it before requests and every 250 ms. Run `node devices.cjs resume /absolute/path/to/policy.json` to remove it. Calls already dispatched may have effects. Check for detached processes.
- For permanent revocation, stop the worker first, then remove its restricted key from authorized_keys. Key removal alone does not terminate established SSH sessions. After registry changes, stop and re-share or restart the coordinator.

## Verification

`node --test test/devices-live.cjs` is an opt-in Unix integration test. It runs a temporary loopback OpenSSH daemon with disposable identities and forced commands. Set `PC_SSHD` to an absolute sshd path if needed. Linux loopback was tested. Native macOS, Windows and separate physical hosts remain unverified.
