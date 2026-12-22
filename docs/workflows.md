# Unattended workflows

PC Use runs a sequence of up to 16 approved steps while the desktop app is open and sharing is enabled. The chat can close. For assistant proposals, the originating sign-in must remain valid. No AI model runs between steps.

## Build a workflow on the desktop

1. In **Connections**, allow **Scheduled requests** and the tools you need for one workspace. **Ask every time** is enough.
2. Open **Automations**. Choose the connection and workspace, then select a trigger and configure each step on the canvas. Steps run in order. A condition applies only to the step that contains it.
3. Resume sharing when you are ready to submit the plan. Review the exact paths, commands, data, run count and expiry in **Approvals**. Select **Authorize workflow** only if every step is safe to run unattended. Keep secrets out of plans because PC Use stores approved definitions in plain text.
4. Open **Automations → My automations** to search by workflow, connection or folder and filter by status. Each card shows the trigger, steps and run count. Select **Details & history** to inspect runs. Switching tabs keeps your draft until you close PC Use. A pending request expires after two minutes.

The canvas opens with the inspector closed. Select a step to edit its settings. Choose **Hide inspector** to reclaim the space. **Expand** hides the sidebar and setup fields while keeping sharing controls visible. Press **Esc** to return. Use **Fit** to see the full sequence. PC Use remembers your sidebar preference on wide windows.

[See the workflow library](my-automations.png)

Desktop proposals use the selected connection’s permissions and a separate local channel. They do not grant the assistant access to the job. To automate file events, ask your assistant to propose the workflow from the MCP sign-in that will make the changes.

## Try a local report

Start with a clean folder and a local page you control. Enable **Scheduled requests**, **Browser automation** and **Create** for that folder. Ask your assistant to call `workspaces`, use its workspace ID and submit this plan with `workflow_create`. Replace the example URL and selector with your own.

```json
{
  "workspace": "11111111-1111-4111-8111-111111111111",
  "name": "Save dashboard status",
  "trigger": { "kind": "delay", "seconds": 60 },
  "maxRuns": 1,
  "ttlSeconds": 600,
  "retries": 1,
  "rollback": false,
  "steps": [
    { "op": "browser", "action": "open", "url": "http://127.0.0.1:3000/" },
    { "op": "browser", "action": "inspect", "selector": "#status" },
    { "op": "browser", "action": "close" },
    { "op": "create", "path": "report.txt", "text": { "fromStep": 2 } }
  ]
}
```

Review the entire plan in **Approvals**. **Authorize workflow** preapproves only those steps, including those set to Ask, until the job expires or stops. Each tool must be enabled at approval and execution. Turning a permission off blocks the step. Use **Deny** if anything looks unfamiliar. A plan is stored in local settings as plain text. Keep passwords, tokens, confidential text and private URLs out of it. PC Use [checks for common credentials](credential-protection.md) when creating or resuming a plan.

After approval the assistant calls `approval_result` with the pending ID to obtain the workflow key. Use `workflow_list` with the same workspace and sign-in to see outcomes. Use `workflow_cancel` with the workspace and key to stop and remove a job. The owner can open **Tasks → Scheduled requests → Details** to inspect the plan and recent history. **Remove** deletes the definition and its run history.

## Steps and limits

- `read` reads a relative UTF-8 file path. `create` writes a new file and refuses to overwrite. Supply literal text or a one-based `fromStep` reference to a prior read, command stdout or browser inspection. The transfer is in memory and limited to 256 KiB. Browser inspection has its own text limits. References cannot set commands, paths, URLs or selectors. A later command can still interpret data from a file. Use inert destinations such as report.txt.
- `write` and `modify` need the exact file version, just like the standalone tools. A changed file or a new app process invalidates that version. Propose a new workflow with a fresh version in those cases.
- `browser` opens an isolated session. Start with `open` and an HTTP(S) URL. Then use `inspect`, `navigate`, `click`, `fill`, `submit`, `network` or `close`. The session closes after the run. Personal tabs and OS input are excluded.
- `execute_command` requires a command, `timeoutMs` from 1,000 to 120,000 and, on native connections, an explicit `sandbox` boolean. For [owner-selected sandboxes](sandbox.md), omit the flag to inherit the policy. A false value is rejected, and a true value requires an offline environment. Each step gets a fresh temporary directory. Optional `cwd` is relative to the workspace. On native connections with `sandbox: true`, a Linux folder workspace and working Bubblewrap installation are required. The working folder stays writable, system runtime directories are mounted read-only and networking is isolated. If unavailable, the step fails. With `sandbox: false`, commands can access your OS account outside the folder. Review scripts and their dependencies, including changes between runs.
- A plan is limited to 32 KiB, 100 runs and a lifetime of 60 seconds to seven days. PC Use retains 20 recent runs per workflow, 16 workflows per connection and 64 total. Remove old jobs to free slots. Four workflows can run concurrently. Runs of one job never overlap.

## Choose one trigger

| Trigger | When it runs |
| --- | --- |
| `{"kind":"delay","seconds":60}` | Once after 1 to 86,400 seconds. |
| `{"kind":"interval","seconds":3600}` | Every 60 to 86,400 seconds. Missed intervals do not accumulate. |
| `{"kind":"event","event":"file_updated"}` | On matching PC Use file operations by the same connection, workspace and sign-in. Also supports `file_created` and `file_moved`. External filesystem changes and other workflow steps do not trigger it. |
| `{"kind":"calendar","days":[1,2,3,4,5],"time":"09:00"}` | At 09:00 UTC Monday through Friday. Use unique ISO weekdays from 1 (Monday) to 7 (Sunday) and a 24-hour UTC time. |
| `{"kind":"webhook"}` | On an authenticated empty POST. The sender cannot supply step arguments. |

Expiry must be later than the first scheduled run. After a pause, a waiting calendar job resumes at the next future slot. If the machine sleeps while sharing remains on, a late tick can run one overdue occurrence. Missed slots never create a backlog. A failed step stops the run and further repeats.

## Filter events and combine bursts

For example, ask your assistant to watch for Markdown files created under `docs` by this sign-in. After five quiet seconds, read a fixed status file and create a review note if it contains a marker. The following is a template for `workflow_create`. Replace the workspace placeholder with the ID from `workspaces`.

```json
{
  "name": "Flag documentation for review",
  "workspace": "WORKSPACE_ID",
  "trigger": {
    "kind": "event", "event": "file_created",
    "directory": "docs", "extension": ".md", "debounceSeconds": 5
  },
  "maxRuns": 1, "ttlSeconds": 86400, "retries": 1, "rollback": false,
  "steps": [
    {"op": "read", "path": "status.txt"},
    {
      "op": "create", "path": "review.txt", "text": "Documentation needs review.",
      "when": {"fromStep": 1, "operator": "contains", "value": "REVIEW_REQUIRED"}
    }
  ]
}
```

- Use `path` for one exact relative path, or combine `directory` and `extension`. A directory includes descendants. Use `.` for the workspace root. Matching is case-sensitive on every OS. Use forward slashes. Extensions start with a dot followed by 1–16 ASCII letters or digits.
- Filters use the resulting path, including the destination of a same-workspace copy, move or rename. Cross-workspace transfers cannot satisfy path filters. The event never supplies a dynamic path to a step.
- Optional `debounceSeconds` waits 1–300 seconds after the last matching event. Another match resets the deadline. Pausing or restarting drops pending events. A match during an active run is ignored. Events and webhooks have a ten-second cooldown. Debounced jobs can wait for cooldown or capacity. Immediate events are dropped while busy.

## Conditional file steps

Only `create`, `write` and `modify` accept `when`. Use the one-based index of an earlier `read`. Choose `equals`, `not_equals`, `contains` or `not_contains` with 1–1,024 characters of literal text. Comparison is case-sensitive and includes whitespace and line endings. A missing, truncated or oversized read (over 256 KiB) fails the run, even for negative tests.

A false comparison marks that step **skipped** and later steps continue. The run still counts toward the budget. A condition cannot guard an entire sequence or change a command, browser action or path. Review every step independently. The saved plan includes the comparison value, so keep secrets out of it. History shows the outcome without storing read contents.

## Signed webhooks

Open **Details → Generate new webhook secret** for a waiting webhook workflow. Give the URL and secret only to a trusted sender. Use HTTPS off the local machine. The secret is specific to this workflow. Rotation, pause, restart, cancellation and expiry invalidate it. Generate a fresh secret after resuming.

Send an empty POST to `/workflow-hook/<key>`. Each request needs a fresh UUID nonce, Unix timestamp within 60 seconds and a hex HMAC-SHA256 signature. The secret is used directly as UTF-8. In Node.js, set the two environment variables securely in the sending service.

```js
import { createHmac, randomUUID } from 'node:crypto'
const url = new URL(process.env.PC_HOOK_URL)
const key = url.pathname.split('/').at(-1)
const time = String(Math.floor(Date.now() / 1000))
const nonce = randomUUID()
const signature = createHmac('sha256', process.env.PC_HOOK_SECRET)
  .update([key, time, nonce].join('.')).digest('hex')
const response = await fetch(url, {
  method: 'POST', redirect: 'error',
  headers: { 'X-PC-Time': time, 'X-PC-Nonce': nonce, 'X-PC-Signature': signature }
})
if (response.status !== 202) throw Error('Trigger rejected')
```

HTTP 202 means PC Use accepted the trigger. Check history for the result. Replay checks and rate limits apply.

## Recovery and rollback

Pause, revoked sign-ins, permission changes and restart stop active work. Review the saved plan and choose **Authorize and resume** after resuming sharing. To move a paused plan to a fresh sign-in under the same connection and workspace, use `workflow_resume` with the original key and workspace. The owner must approve the new sign-in before it can control the job or see history. Use this route for file-event workflows after reconnecting.

Read-only file reads and browser inspect/network calls retry up to three times with increasing delays. Interrupted runs with only file reads can restart from the beginning after owner review. If an action may already have changed something, PC Use marks the run interrupted and prevents replay. Check the affected files or accounts before proposing a replacement. Already dispatched actions and detached processes may survive cancellation.

With `rollback: true`, a later failure attempts to restore prior write and modify edits in reverse order from in-memory backups. Restoration stops if the text changed, a backup was evicted or permissions were withdrawn. Check history for incomplete restoration. File creation, command effects, browser actions, cancellation and crashes are outside automatic rollback.
