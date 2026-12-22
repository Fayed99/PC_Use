'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const { detectCapabilities, refreshCapabilities, clearCache } = require('../src/core/capabilities.cjs')
const { operations } = require('../src/core/control.cjs')

const VALID_STATUS = new Set(['available', 'limited', 'unavailable'])
const VALID_OPS = new Set(operations)

function makeElectron(overrides = {}) {
  return {
    BrowserWindow: function BrowserWindow() {},
    desktopCapturer: { getSources: async () => [] },
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => null },
    clipboard: { readText: () => '', writeText: () => {} },
    shell: { openExternal: async () => {} },
    systemPreferences: { getMediaAccessStatus: () => 'granted' },
    ...overrides,
  }
}

function makeFs(executables = [], files = {}) {
  const execSet = new Set(executables.map(p => p.toLowerCase()))
  return {
    isExecutable: async p => execSet.has(String(p).toLowerCase()),
    readFile: async p => {
      if (Object.prototype.hasOwnProperty.call(files, p)) return files[p]
      throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
    },
  }
}

function assertValidCapabilities(list) {
  a.ok(Array.isArray(list) && list.length >= 10)
  const ids = new Set()
  for (const item of list) {
    a.deepEqual(Object.keys(item).sort(), ['detail', 'id', 'name', 'status', 'tools'])
    a.equal(typeof item.id, 'string')
    a.ok(!ids.has(item.id), `duplicate capability id: ${item.id}`)
    ids.add(item.id)
    a.equal(typeof item.name, 'string')
    a.ok(VALID_STATUS.has(item.status), `invalid status ${item.status} for ${item.id}`)
    a.equal(typeof item.detail, 'string')
    a.ok(item.detail.length > 0)
    a.ok(Array.isArray(item.tools))
    if (item.status !== 'unavailable') {
      a.deepEqual(item.tools, [], `tools must be empty when ${item.id} is ${item.status}`)
    }
    for (const op of item.tools) {
      a.ok(VALID_OPS.has(op), `unknown control.cjs op "${op}" in ${item.id}`)
    }
  }
}

function byId(list) {
  return Object.fromEntries(list.map(c => [c.id, c]))
}

test('simulated Linux X11 full environment reports all capabilities available', async () => {
  const fsMock = makeFs([
    '/app/bin/files',
    '/app/bin/cloudflared',
    '/bin/sh',
    '/bin/bash',
    '/usr/bin/bwrap',
    '/usr/bin/git',
    '/usr/bin/gh',
    '/usr/bin/npm',
    '/usr/bin/go',
    '/usr/bin/docker',
    '/usr/bin/psql',
    '/usr/bin/mysql',
    '/usr/bin/lspci',
    '/usr/bin/tesseract',
    '/usr/bin/xdotool',
    '/usr/bin/firefox',
  ])

  const caps = await detectCapabilities({
    platform: 'linux',
    arch: 'x64',
    binDir: '/app/bin',
    env: { DISPLAY: ':0', PATH: '/usr/bin:/bin' },
    electron: makeElectron(),
    hasFetch: true,
    ...fsMock,
  })

  assertValidCapabilities(caps)
  const map = byId(caps)
  for (const id of ['files', 'shell', 'terminals', 'sandbox', 'developer', 'automation', 'system', 'browser', 'desktop', 'input', 'tunnels', 'updates']) {
    a.equal(map[id].status, 'available', `${id} should be available`)
    a.deepEqual(map[id].tools, [])
  }
})

test('simulated Linux Wayland handles Hyprland, Sway, generic Wayland, and disabled userns', async () => {
  // Hyprland with partial Wayland tools (wtype + hyprctl, no ydotool, no tesseract, userns disabled)
  const hyprCaps = await detectCapabilities({
    platform: 'linux',
    arch: 'x64',
    binDir: '/app/bin',
    env: {
      XDG_SESSION_TYPE: 'wayland',
      WAYLAND_DISPLAY: 'wayland-0',
      HYPRLAND_INSTANCE_SIGNATURE: 'abc',
      PATH: '/usr/bin:/bin',
    },
    electron: makeElectron(),
    hasFetch: true,
    ...makeFs(
      ['/app/bin/files', '/bin/sh', '/bin/bash', '/usr/bin/bwrap', '/usr/bin/wtype', '/usr/bin/hyprctl', '/usr/bin/git'],
      { '/proc/sys/kernel/unprivileged_userns_clone': '0\n' }
    ),
  })
  assertValidCapabilities(hyprCaps)
  const hypr = byId(hyprCaps)
  a.equal(hypr.sandbox.status, 'unavailable')
  a.match(hypr.sandbox.detail, /user namespaces/i)
  a.deepEqual(hypr.sandbox.tools, [])
  a.equal(hypr.desktop.status, 'limited')
  a.match(hypr.desktop.detail, /tesseract/i)
  a.equal(hypr.input.status, 'limited')
  a.match(hypr.input.detail, /wtype/i)
  a.match(hypr.input.detail, /hyprctl/i)
  a.match(hypr.input.detail, /ydotool/i)
  a.equal(hypr.tunnels.status, 'limited')

  // Generic Wayland with zero input utilities and no launch apps -> input unavailable
  const bareWayland = byId(await detectCapabilities({
    platform: 'linux',
    arch: 'x64',
    binDir: '/app/bin',
    env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', PATH: '/usr/bin:/bin' },
    electron: makeElectron(),
    hasFetch: true,
    ...makeFs(['/app/bin/files', '/bin/sh']),
  }))
  a.equal(bareWayland.input.status, 'unavailable')
  a.deepEqual(bareWayland.input.tools, ['input'])
  a.equal(bareWayland.terminals.status, 'limited')
})

test('simulated headless Linux disables graphical features while keeping core tools usable', async () => {
  const caps = await detectCapabilities({
    platform: 'linux',
    arch: 'x64',
    binDir: '/app/bin',
    env: { PATH: '/usr/bin:/bin' },
    electron: null,
    hasFetch: true,
    ...makeFs(['/app/bin/files', '/bin/sh', '/bin/bash', '/usr/bin/git']),
  })
  assertValidCapabilities(caps)
  const map = byId(caps)

  a.equal(map.files.status, 'available')
  a.equal(map.shell.status, 'available')
  a.equal(map.terminals.status, 'available')
  a.equal(map.automation.status, 'available')
  a.equal(map.browser.status, 'unavailable')
  a.deepEqual(map.browser.tools, ['browser'])
  a.equal(map.desktop.status, 'unavailable')
  a.deepEqual(map.desktop.tools, ['desktop'])
  a.equal(map.input.status, 'unavailable')
  a.deepEqual(map.input.tools, ['input'])
  a.equal(map.updates.status, 'limited')
})

test('simulated macOS detects Screen Recording denial and platform limits accurately', async () => {
  const caps = await detectCapabilities({
    platform: 'darwin',
    arch: 'arm64',
    binDir: '/app/bin',
    env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin' },
    electron: makeElectron({
      systemPreferences: { getMediaAccessStatus: () => 'denied' },
    }),
    hasFetch: true,
    ...makeFs([
      '/app/bin/files',
      '/app/bin/cloudflared',
      '/bin/sh',
      '/bin/zsh',
      '/usr/sbin/system_profiler',
      '/usr/bin/pmset',
      '/opt/homebrew/bin/tesseract',
      '/usr/bin/git',
    ]),
  })
  assertValidCapabilities(caps)
  const map = byId(caps)

  a.equal(map.files.status, 'available')
  a.equal(map.system.status, 'available')
  a.equal(map.browser.status, 'available')
  a.equal(map.desktop.status, 'limited')
  a.deepEqual(map.desktop.tools, [])
  a.match(map.desktop.detail, /Screen Recording/i)
  a.equal(map.input.status, 'unavailable')
  a.deepEqual(map.input.tools, ['input'])
  a.equal(map.sandbox.status, 'unavailable')
  a.deepEqual(map.sandbox.tools, [])
})

test('simulated Windows resolves .exe binaries, ComSpec, PowerShell, and platform limits', async () => {
  const caps = await detectCapabilities({
    platform: 'win32',
    arch: 'x64',
    binDir: 'C:\\PCUse\\bin',
    env: {
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      SystemRoot: 'C:\\Windows',
      PATH: 'C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Program Files\\Git\\cmd',
      PATHEXT: '.EXE;.CMD;.BAT',
    },
    electron: makeElectron(),
    hasFetch: true,
    ...makeFs([
      'C:\\PCUse\\bin\\files.exe',
      'C:\\PCUse\\bin\\cloudflared.exe',
      'C:\\Windows\\System32\\cmd.exe',
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      'C:\\Program Files\\Git\\cmd\\git.exe',
    ]),
  })
  assertValidCapabilities(caps)
  const map = byId(caps)

  a.equal(map.files.status, 'available')
  a.equal(map.shell.status, 'available')
  a.equal(map.terminals.status, 'available')
  a.equal(map.system.status, 'available')
  a.equal(map.browser.status, 'available')
  a.equal(map.tunnels.status, 'available')
  a.equal(map.updates.status, 'available')
  a.equal(map.input.status, 'unavailable')
  a.deepEqual(map.input.tools, ['input'])
  a.equal(map.sandbox.status, 'unavailable')
  a.deepEqual(map.sandbox.tools, [])
})

test('missing file helper binary cascades unavailability to file, shell, terminal, and automation ops', async () => {
  const caps = await detectCapabilities({
    platform: 'linux',
    arch: 'x64',
    binDir: '/app/bin',
    env: { DISPLAY: ':0', PATH: '/usr/bin:/bin' },
    electron: makeElectron(),
    hasFetch: true,
    ...makeFs(['/bin/sh', '/bin/bash']),
  })
  assertValidCapabilities(caps)
  const map = byId(caps)

  a.equal(map.files.status, 'unavailable')
  a.ok(map.files.tools.includes('read'))
  a.ok(map.files.tools.includes('write'))
  a.equal(map.shell.status, 'unavailable')
  a.deepEqual(map.shell.tools, ['execute_command'])
  a.equal(map.terminals.status, 'unavailable')
  a.deepEqual(map.terminals.tools, ['terminal_start'])
  a.equal(map.automation.status, 'unavailable')
  a.deepEqual(map.automation.tools, ['schedule'])
})

test('live host probe returns valid capabilities, caches results, and refreshes on demand', async () => {
  clearCache()
  const first = await detectCapabilities()
  assertValidCapabilities(first)

  // Mutating returned array must not corrupt cache
  first[0].status = 'mutated'
  const second = await detectCapabilities()
  a.notEqual(second[0].status, 'mutated')
  assertValidCapabilities(second)

  const refreshed = await refreshCapabilities()
  assertValidCapabilities(refreshed)
})

test('selected app compatibility does not depend on global mouse tools',async()=>{
 const caps=async env=>byId(await detectCapabilities({
  platform:'linux',arch:'x64',binDir:'/app/bin',env:{PATH:'/usr/bin',...env},
  electron:makeElectron(),...makeFs(['/usr/bin/python3'],{'/app/bin/input-linux.py':'# fixture'})
 }))
 a.equal((await caps({})).selectedApps.status,'unavailable')
 const report=await caps({WAYLAND_DISPLAY:'wayland-0'})
 a.equal(report.input.status,'unavailable')
 a.equal(report.selectedApps.status,'limited')
 a.match(report.selectedApps.detail,/AT-SPI/)
})

test('a recovered graphical session enables only the launcher in a headless process',async()=>{
 const caps=byId(await detectCapabilities({platform:'linux',env:{},...makeFs(['/usr/bin/firefox']),
  linuxSession:async()=>({DISPLAY:':2'})}))
 a.equal(caps.input.status,'limited')
 a.match(caps.input.detail,/launches only/)
 a.equal(caps.desktop.status,'unavailable')
})
