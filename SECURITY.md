# Security and recovery

[Credential protection](docs/credential-protection.md) explains which activity fields are masked and which outputs can still contain secrets.

Use a separate connection for each assistant and start with a dedicated folder. Read access may send file contents to a provider. Whole-computer access can expose personal data, and editing scripts can change what runs on your computer. Folder exclusions cannot detect every secret.

- Treat files and prompts as untrusted. Treat [registry listings](docs/registry.md) as untrusted publisher content. Check the operator and package source independently. Online searches send the search term to the official registry. Inspect paths and proposed edits before approval. Large changes may not include a full preview.
- Never share a local key, pairing code, tunnel token, or sign-in callback URL. Pair only on the expected PC Use origin. Cloudflare or another HTTPS proxy can see traffic.
- PC Use stores folder paths, permissions, the custom origin, public OAuth registrations and up to 1,000 activity events in Electron's user data directory. Keep that directory private. Authentication tokens and confidential client registrations are memory-only.
- [Saved skills](docs/skills.md) contain plain text in local settings. Inspect instructions for secrets and unsafe requests before sharing. Every session using the selected connection can retrieve the instructions and may retain them after revocation.
- If access is unexpected, use **Dashboard → Emergency stop** or the registered **Ctrl+Shift+F12** shortcut. This pauses sharing and invalidates local keys, OAuth access and refresh tokens, pending sign-ins and pairing codes. Saved permissions remain. Inspect Activity and revoke unwanted connections before pairing again. Regular Pause keeps local sign-ins valid. Stop any external tunnel separately. An operation already sent to the file helper may finish. Pausing cannot retract files or names already sent.

## Activity reports

Choose **Activity → Export activity** and select a new JSON file in a private folder outside shared workspaces. Choose a local filesystem with hard link support so PC Use can publish the complete report without replacing an existing file. Windows inherits the folder’s access permissions. The export includes up to 1,000 events across all connections, regardless of the search filter. New events have independent event and request IDs so you can match decisions to requests without sharing approval keys. The report omits path fields, raw arguments and results. Names, timestamps, plugin labels, shortcut summaries and pointer coordinates can still be sensitive. Review reports before sharing. Redaction is best effort. Local activity and exports can be changed by anyone with sufficient file access.

## Recovering a file

Linux uses the freedesktop home Trash on the same mount. Inspect the matching `.trashinfo` record if restoration fails. On Windows and macOS, a native Trash restore may return the file to a hidden `.folderport-*` staging directory beside the original. After an interrupted operation, pause sharing and inspect hidden recovery files before removing anything. Copy recovered data somewhere separate before restoring.

## Reporting a security issue

Use **Security → Report a vulnerability** on GitHub if available. Otherwise ask the maintainer for a private reporting channel without posting sensitive details. Include the version, OS and steps using synthetic files. Remove tokens, private paths, activity records and personal data from screenshots and logs.

## Desktop preview permissions

Automatic access applies to every sign-in under the saved connection. Use a separate connection per assistant. **Allow** persists across restarts. **Trusted session** only overrides selected Ask rules in memory. It ends on timeout, pause, quit, revocation or saving new permissions. Ending a session clears tracked tasks, browser sessions, schedules, pending approvals and uncollected results for that connection. A timer starts immediately even when sharing is paused. Check Activity for grants and requests.

When a connection time limit expires, its permissions switch off. Changing the timer afterward does not restore them. Review access before granting permissions again. PC Use checks expiration before queued changes start and before returning results. Actions already sent to an application or the operating system may still finish. Check for side effects before retrying.

**Resource limits** apply across all sign-ins for a saved connection. PC Use accepts up to five simultaneous MCP HTTP requests per connection and ten per server. HTTP 429 includes a one-second retry hint. Separately, each connection can use five active operation slots and ten pending approvals, with app-wide limits of ten and twenty. Workflow steps and paired-device calls share operation slots. If approval is blocked because the app is busy, the request stays pending until decided, cancelled or expired.

Collect approval results promptly. PC Use keeps up to 12 per connection and 24 overall for up to two minutes. Estimated result data is capped at 288 MiB per connection and 576 MiB overall. Older results may be evicted early. These budgets cover saved results only. They do not cap total process memory or the resources used by commands. Check for side effects before repeating a request with a missing result.

**Paired devices** have a separate, optional grant. The first sign-in under the selected connection to use a device tool receives access for up to one hour. Local folder rules do not constrain remote grants. Use a dedicated connection and verify the remote policies before sharing. Standalone stdio coordinators trust their launcher and run until stopped. Protect registry files, OpenSSH configuration, known hosts, worker policies and authorized keys from agent writes. Use unique restricted keys and isolated OS accounts. Named jobs may execute code from the workspace. Never combine untrusted uploads with automatic execution. [Pairing, stop controls and revocation](docs/devices.md).

**Unattended workflows** always need a separate owner decision, even when all tools are set to Allow. That decision preauthorizes the exact plan, including Ask steps. Off still blocks execution. Review commands, destinations, data sources and every repeat. A plan can copy untrusted output into a file or run code that changes after approval. Do not use secrets in a plan. PC Use stores the definition in local settings as plain text. Run history omits output and webhook secrets stay in memory. A restart, pause or loss of the originating grant stops automatic execution. Review interrupted work before creating any replacement. [Workflow security and recovery](docs/workflows.md).

**Native commands use a workspace as a starting directory.** Ordinary commands can access your entire OS account, including files excluded by the file helper. Only approve code you understand. The legacy Linux sandbox flag on native connections still grants write access throughout its working directory. The [connection sandbox](docs/sandbox.md) uses temporary storage. Only use trusted local images. Development mode can send project contents over the network. Use disposable projects. Pause sharing to stop tracked tasks and clear active approvals. Check for surviving processes separately.

**Emergency stop.** Check shortcut availability on Dashboard. The button and Ctrl+Shift+F12 both sign out agents, cancel tracked requests and temporary trust, disconnect the built-in relay client, stop the temporary tunnel and show PC Use. The on-screen Pause sharing button leaves the tunnel available for pairing. An external relay or tunnel must be stopped separately. Shortcut registration can fail if another program owns it or the desktop does not support it. Test the shortcut on your desktop before relying on it.

Pausing signals running desktop input utilities to stop and attempts to release an interrupted drag. Already delivered or queued OS input can still take effect. Launched applications can remain open. The shortcut cannot guarantee recovery if PC Use or the OS hangs. On upgrade, old Ask and Allow desktop input grants are blocked until the owner reviews them in Connections. Restoring a grant applies to every sign-in using that connection. Choosing either option ends active work and temporary trust for that connection.

Screen and clipboard requests can share secrets. System-wide keyboard and mouse requests run silently in the background without hiding or refocusing the PC Use window so the target application keeps focus; when explicit approval is required, PC Use restores focus to the previous application after approval. Check the application and focus first. Browser windows can access localhost and make changes to accounts. Console and network redaction catches common credential patterns only. Terminal output, page text, screenshots, uploaded data and clipboard contents can contain unfiltered secrets.

**Optional shared tabs** use a separate loopback WebSocket on 127.0.0.1 port 47664. Never forward this port. PC Use and the extension authenticate with a single-use two-minute code. The first successful shared list or action binds the tab to that connection’s login channel and workspace. Sharing expires after at most one hour. A browser permission also covers transfers of up to 4 MiB per file. Only pair on trusted sites and treat all page content as untrusted input to your assistant. Site scripts, embedded frames visible in screenshots and account actions can expose data beyond the current page. Stopping sharing cannot undo actions already dispatched.

**Activity** keeps the most recent 1,000 events locally. It records input requested through PC Use, including pointer coordinates when supplied, mouse buttons, drags, scrolling, shortcuts and browser click or submit actions. Typing, browser fills and terminal input show character counts. Plain printable keys are hidden and normal modifier shortcuts such as Ctrl+C are named. Activity excludes form values, selectors, typed contents and utility errors. A pending approval can still show the submitted details so you can review them.

This is a request history, not a recording of physical devices. It cannot establish which app received input or what a shell command did internally. A dispatch interrupted by shutdown is marked **Outcome unknown** on restart. OS shortcuts can launch apps or change settings, so keep desktop input on **Ask every time** unless you trust the connection.

Text recovery data lives in desktop memory. Recent activity retains operation and path metadata. Keep independent backups before approving large changes. Read the [preview guide](docs/feature-preview.md) for limits and unsupported operations.

## Selected app control

Each selection identifies a running process instance and can cover multiple windows or documents in that process. An approved control can trigger further actions, including opening other apps, running programs or submitting data. The selected app supplies its own accessibility labels and actions. Only select trusted apps. Inspect can expose labels and document information. Avoid granting access to password managers, terminals or other apps with sensitive controls.

Selected-app permissions cover the input tool only. Other grants, especially commands, terminal sessions, file modifications, desktop capture and clipboard access, have independent reach. Leave them off when they are unnecessary. Neither the indicator in PC Use nor the emergency shortcut can undo an action already delivered.

## Local plugins

Review the operation, path and search options before enabling a shortcut. Names and descriptions come from the author. Keep passwords and tokens out of manifests. PC Use stores imported definitions locally and runs only supported read-only file operations. It never executes plugin code or fetches a remote package.

Installation grants no access. The owner enables a specific manifest for a saved connection. Each call inherits the underlying workspace rules and approvals. Grants end on pause, restart or a change to that connection's access. Disabling a plugin leaves the connection’s ordinary file permissions intact.

## External MCP servers

Only the desktop owner can connect a server, supply credentials or grant tools. These grants are independent of workspace file permissions. External servers have their own authority, including any rights of the account behind a bearer token. A local server is trusted native code running under your user account. Connecting starts it immediately and automatic recovery can start it again.

Each external tool call requires separate approval. Review the destination and arguments before approving. PC Use suppresses external tool descriptions and returns text as untrusted data. Names and results can still mislead people and models. Never rely on output redaction to contain an untrusted server. Pause sharing to clear the session. Already dispatched actions may finish. See [MCP server limits](docs/mcp-servers.md).

## Self-hosted relay

Treat the relay host and TLS proxy as trusted infrastructure. They can inspect and modify all traffic. Use a dedicated hostname per desktop and protect the reusable relay file like a password. The desktop connects outbound over WSS. The relay token authenticates this link only. Assistants still need their own OAuth pairing and the desktop enforces its saved access rules.

The desktop accepts only the supported PC Use routes and forwards them to its current loopback listener. Both endpoints filter headers and bound request and response sizes. Pause sharing to disconnect and discard the in-memory link. Disconnecting cannot undo an action already dispatched. See [relay setup and rotation](docs/relay.md).
