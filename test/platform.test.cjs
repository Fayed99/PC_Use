'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')

const { workspace, helper, runCommand } = require('../src/files/files.cjs')
const { Tasks } = require('../src/execution/tasks.cjs')
const { snapshot } = require('../src/desktop/system.cjs')
const { desktop: runDesktop } = require('../src/desktop/desktop.cjs')
const { input: runInput } = require('../src/desktop/input.cjs')
const { commands: devCommands } = require('../src/execution/developer.cjs')
const { Browser } = require('../src/desktop/browser.cjs')
const { Automations } = require('../src/automation/automation.cjs')

test('platform filesystem helper, path guards, and shell execution work across OSes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-plat-fs-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))

  const w = await workspace(dir, 'Portable')
  await helper(w, { op: 'create', path: 'nested', folder: true })
  await helper(w, { op: 'create', path: 'nested/café-夏.txt', text: 'hello cross-platform' })

  const read = await helper(w, { op: 'read', path: 'nested/café-夏.txt' })
  a.equal(read.text, 'hello cross-platform')

  // Traversal and cross-platform unsafe path forms are rejected everywhere
  for (const bad of ['../escape', '/etc/passwd', 'a\\b', 'foo:bar', '.ssh']) {
    await a.rejects(helper(w, { op: 'browse', path: bad }))
  }

  // runCommand executes via the native platform shell
  const cmd = process.platform === 'win32' ? 'echo pc-use-ok' : 'printf pc-use-ok'
  const out = await runCommand(w, { command: cmd, cwd: 'nested', timeoutMs: 10000 })
  a.equal(out.exitCode, 0)
  a.match(out.stdout, /pc-use-ok/)
})

test('headless stdio MCP server exposes read-only tools and enforces absolute path CLI usage', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-plat-headless-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'headless portable ok')

  // Rejects relative paths and missing arguments
  for (const args of [[], ['relative/path']]) {
    a.throws(
      () => execFileSync(process.execPath, [path.join(__dirname, '..', 'headless.cjs'), ...args], {
        stdio: 'pipe',
        timeout: 5000
      }),
      err => err.status !== 0 && /Usage: node headless\.cjs/.test(String(err.stderr))
    )
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(__dirname, '..', 'headless.cjs'), dir],
    stderr: 'pipe'
  })
  const client = new Client({ name: 'platform-test', version: '1.0.0' })
  t.after(async () => {
    try { await client.close() } catch {}
    try { await transport.close() } catch {}
  })

  await client.connect(transport)
  const { tools } = await client.listTools()
  const names = tools.map(tool => tool.name).sort()
  a.deepEqual(names, [
    'browse', 'duplicates', 'extract_document', 'metadata',
    'read', 'read_binary', 'read_image', 'search', 'snapshot', 'workspaces'
  ])

  const wsRes = await client.callTool({ name: 'workspaces', arguments: {} })
  const workspaces = JSON.parse(wsRes.content[0].text)
  a.equal(workspaces.length, 1)

  const readRes = await client.callTool({
    name: 'read',
    arguments: { workspace: workspaces[0].id, path: 'readme.txt' }
  })
  a.equal(JSON.parse(readRes.content[0].text).text, 'headless portable ok')
})

test('terminal sessions scrub inherited secret env vars and never silently weaken sandbox requests', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-plat-term-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))

  const w = await workspace(dir, 'Term')
  const tasks = new Tasks()
  t.after(() => tasks.clear(() => true))

  const oldSecret = process.env.PC_USE_HOST_SECRET
  process.env.PC_USE_HOST_SECRET = 'do-not-leak'
  t.after(() => {
    if (oldSecret === undefined) delete process.env.PC_USE_HOST_SECRET
    else process.env.PC_USE_HOST_SECRET = oldSecret
  })

  const checkCmd = process.platform === 'win32'
    ? 'echo [%PC_USE_HOST_SECRET%]'
    : 'printf "[%s]" "${PC_USE_HOST_SECRET:-}"'
  const started = await tasks.run({
    id: 'c1', channel: 'ch1', workspace: w.name, client: 'Test', w,
    op: 'terminal_start', args: { workspace: w.id, command: checkCmd }
  })
  const out = await tasks.run({
    id: 'c1', channel: 'ch1', workspace: w.name, client: 'Test', w,
    op: 'terminal_read', args: { workspace: w.id, session: started.session, cursor: 0, waitMs: 3000 }
  })
  a.ok(!out.output.includes('do-not-leak'), 'Terminal session must not inherit host secrets')

  // Sandbox boundary: on non-Linux or when bwrap is absent, sandbox:true must block rather than fall back
  const hasBwrap = process.platform === 'linux' && fs.existsSync('/usr/bin/bwrap')
  if (!hasBwrap) {
    await a.rejects(
      tasks.run({
        id: 'c1', channel: 'ch1', workspace: w.name, client: 'Test', w,
        op: 'terminal_start', args: { workspace: w.id, command: 'echo hi', sandbox: true }
      }),
      /Sandbox requires a Linux folder workspace|Unable to launch shell or sandbox/
    )
  }
})

test('system telemetry snapshot returns normalized schema without throwing on any host or container', async () => {
  const snap = await snapshot()
  a.equal(typeof snap, 'object')
  a.equal(snap.platform, process.platform)
  a.equal(typeof snap.hostname, 'string')
  a.ok(typeof snap.uptime === 'number' && snap.uptime >= 0)
  a.ok(snap.cpuPercent === null || (typeof snap.cpuPercent === 'number' && snap.cpuPercent >= 0 && snap.cpuPercent <= 100))
  a.ok(snap.ramTotal === null || (typeof snap.ramTotal === 'number' && snap.ramTotal > 0))
  a.ok(snap.diskTotal === null || (typeof snap.diskTotal === 'number' && snap.diskTotal > 0))
  a.ok(snap.batteryPercent === null || typeof snap.batteryPercent === 'number')
  a.ok(snap.gpus === null || Array.isArray(snap.gpus))
})

test('desktop capture, desktop input, browser, developer commands, and automations fail safely when capabilities are absent', async () => {
  // Desktop capture without Electron (headless / plain Node)
  await a.rejects(runDesktop({ action: 'monitors' }, { electron: null }), /Electron/i)

  // macOS screen recording denial
  await a.rejects(
    runDesktop(
      { action: 'screenshot' },
      {
        platform: 'darwin',
        electron: {
          systemPreferences: { getMediaAccessStatus: () => 'denied' },
          screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ id: 1, bounds: { width: 100, height: 100 } }) },
          desktopCapturer: { getSources: async () => [] }
        }
      }
    ),
    /Screen Recording/i
  )

  // Linux Wayland portal denial
  await a.rejects(
    runDesktop(
      { action: 'screenshot' },
      {
        platform: 'linux',
        env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
        electron: {
          screen: { getAllDisplays: () => [{ id: 1, bounds: { width: 800, height: 600 }, scaleFactor: 1 }], getPrimaryDisplay: () => ({ id: 1 }) },
          desktopCapturer: { getSources: async () => [] }
        }
      }
    ),
    /Wayland portal/i
  )

  // Desktop input rejects unsupported OSes and headless Linux sessions
  await a.rejects(runInput({ action: 'click', x: 10, y: 10 }, { platform: 'win32', env: {} }), /Linux/i)
  await a.rejects(runInput({ action: 'click', x: 10, y: 10 }, { platform: 'darwin', env: {} }), /Linux/i)
  await a.rejects(runInput({ action: 'click', x: 10, y: 10 }, { platform: 'linux', env: {} }), /display|session|X11|Wayland/i)

  // Browser automation rejects cleanly without Electron BrowserWindow
  const browser = new Browser({ electron: {} })
  await a.rejects(browser.run('owner-1', { action: 'open', url: 'https://example.com' }), /BrowserWindow is unavailable/i)
  await a.rejects(browser.run('owner-1', { action: 'open', url: 'file:///etc/passwd' }), /http and https/i)

  // Developer fixed command map is populated for the current OS
  a.ok(Object.keys(devCommands).length >= 15)
  for (const [name, cmd] of Object.entries(devCommands)) {
    a.ok(typeof cmd === 'string' && cmd.trim().length > 0, `developer command ${name} must be non-empty`)
  }

  // Automations run purely in memory without OS or network dependencies
  let t = 1000
  const auto = new Automations({ now: () => t, request: async () => ({ pending: 'ok' }) })
  auto.add({ id: 'u1', channel: 'c1', workspace: 'w1' }, { command: 'echo ok', delaySeconds: 5 })
  t = 6000
  const ran = await auto.tick()
  a.equal(ran.length, 1)
  a.equal(ran[0].pending, 'ok')
})
