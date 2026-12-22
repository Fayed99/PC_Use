'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { _internal: inputInternal } = require('../desktop/input.cjs')
const APP_ALIASES = inputInternal.APP_ALIASES

const CACHE_TTL_MS = 60_000

const FILE_OPS = Object.freeze([
  'browse',
  'search',
  'find_files',
  'semantic_search',
  'read',
  'read_image',
  'read_binary',
  'extract_document',
  'metadata',
  'duplicates',
  'snapshot',
  'create',
  'write',
  'modify',
  'copy_file',
  'move_file',
  'rename_file',
  'delete',
  'compress_zip',
  'extract_zip',
  'upload_binary',
])

const DEV_TOOLS = Object.freeze(['git', 'gh', 'npm', 'go', 'docker', 'psql', 'mysql'])

let cache = null
let inFlight = null

function getElectron(deps = {}) {
  if (deps.electron !== undefined) return deps.electron
  try {
    const mod = require('electron')
    if (mod && typeof mod === 'object') return mod
  } catch {
    // Not running inside Electron main process.
  }
  return null
}

function defaultBinDir(platform, arch, resourcesPath, baseDir = path.resolve(__dirname, '../..')) {
  const dirPlatform = ({ darwin: 'mac', win32: 'win' })[platform] || platform
  if (resourcesPath && String(baseDir).endsWith('app.asar')) {
    return path.join(resourcesPath, 'bin')
  }
  return path.join(baseDir, 'bin', `${dirPlatform}-${arch}`)
}

function makePathHelpers(deps = {}) {
  const platform = deps.platform || process.platform
  const env = deps.env || process.env
  const pathMod = platform === 'win32' ? path.win32 : path.posix
  const delimiter = platform === 'win32' ? ';' : ':'

  const isExecutable = deps.isExecutable || (async target => {
    if (!target || typeof target !== 'string') return false
    try {
      const stat = await fs.promises.stat(target)
      if (!stat.isFile()) return false
      const mode = platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK
      await fs.promises.access(target, mode)
      return true
    } catch {
      return false
    }
  })

  const readFile = deps.readFile || (p => fs.promises.readFile(p, 'utf8'))

  const pathDirs = String(env.PATH || env.Path || '')
    .split(delimiter)
    .map(s => s.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)

  const winExts = platform === 'win32'
    ? String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
      .split(';')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
    : ['']

  const foundCache = new Map()

  async function findBinary(name) {
    if (!name) return null
    if (foundCache.has(name)) return foundCache.get(name)

    const hasSep = name.includes('/') || name.includes('\\')
    if (hasSep) {
      const ok = await isExecutable(name)
      const res = ok ? name : null
      foundCache.set(name, res)
      return res
    }

    const lower = name.toLowerCase()
    const hasWinExt = platform === 'win32' && winExts.some(ext => ext && lower.endsWith(ext))
    const candidates = platform === 'win32' && !hasWinExt
      ? winExts.map(ext => name + ext)
      : [name]

    for (const dir of pathDirs) {
      for (const candidate of candidates) {
        const full = pathMod.join(dir, candidate)
        if (await isExecutable(full)) {
          foundCache.set(name, full)
          return full
        }
      }
    }

    foundCache.set(name, null)
    return null
  }

  return { platform, env, pathMod, isExecutable, readFile, findBinary }
}

function getDisplaySession(platform, env) {
  if (platform === 'darwin') return 'macos'
  if (platform === 'win32') return 'windows'
  if (platform === 'linux') {
    if (env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY)) return 'wayland'
    if (Boolean(env.DISPLAY)) return 'x11'
    return 'headless'
  }
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY) ? 'graphical' : 'headless'
}

function makeEntry(id, name, status, detail, tools = []) {
  return {
    id,
    name,
    status,
    detail,
    tools: status === 'unavailable' ? [...tools] : [],
  }
}

async function probeAll(deps = {}) {
  const { platform, env, pathMod, isExecutable, readFile, findBinary } = makePathHelpers(deps)
  const arch = deps.arch || process.arch
  const electron = getElectron(deps)
  const binDir = deps.binDir || defaultBinDir(platform, arch, deps.resourcesPath ?? process.resourcesPath)
  const session = getDisplaySession(platform, env)
  const hasFetch = deps.hasFetch !== undefined ? Boolean(deps.hasFetch) : typeof globalThis.fetch === 'function'

  // 1. Files & helper binary
  const helperName = platform === 'win32' ? 'files.exe' : 'files'
  const helperPath = pathMod.join(binDir, helperName)
  const helperAvailable = await isExecutable(helperPath)
  const filesCap = helperAvailable
    ? makeEntry('files', 'Files & helper', 'available', 'Rooted file helper is ready for workspace access.')
    : makeEntry(
      'files',
      'Files & helper',
      'unavailable',
      'File helper binary is missing. Run "npm run build" or reinstall PC Use to restore file access.',
      FILE_OPS
    )

  // 2. Shell commands (files.cjs runCommand)
  const defaultShellPath = platform === 'win32'
    ? (env.ComSpec || 'cmd.exe')
    : '/bin/sh'
  const shellBin = await findBinary(defaultShellPath)
  const shellCap = !helperAvailable
    ? makeEntry(
      'shell',
      'Shell commands',
      'unavailable',
      'Requires the file helper binary to resolve workspace directories safely.',
      ['execute_command']
    )
    : shellBin
      ? makeEntry('shell', 'Shell commands', 'available', `Command execution ready using ${shellBin}.`)
      : makeEntry(
        'shell',
        'Shell commands',
        'unavailable',
        platform === 'win32'
          ? 'Command Prompt (ComSpec / cmd.exe) was not found. Restore ComSpec or cmd.exe on PATH.'
          : 'POSIX shell (/bin/sh) was not found on this system.',
        ['execute_command']
      )

  // 3. Interactive terminals (tasks.cjs)
  const terminalShellCandidates = platform === 'win32'
    ? [
      ['cmd', env.ComSpec || 'cmd.exe'],
      ['powershell', env.SystemRoot ? pathMod.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe'],
    ]
    : [
      ['sh', '/bin/sh'],
      ['bash', '/bin/bash'],
      ['zsh', '/bin/zsh'],
    ]
  const foundShells = []
  for (const [label, target] of terminalShellCandidates) {
    if (await findBinary(target)) foundShells.push(label)
  }
  let terminalsCap
  if (!helperAvailable) {
    terminalsCap = makeEntry(
      'terminals',
      'Interactive terminals',
      'unavailable',
      'Requires the file helper binary to resolve workspace directories safely.',
      ['terminal_start']
    )
  } else if (foundShells.length === 0) {
    terminalsCap = makeEntry(
      'terminals',
      'Interactive terminals',
      'unavailable',
      platform === 'win32'
        ? 'No supported shell (cmd or PowerShell) was found.'
        : 'No supported POSIX shell (/bin/sh, /bin/bash, or /bin/zsh) was found.',
      ['terminal_start']
    )
  } else if (platform === 'win32' && foundShells.length === 1) {
    const missing = foundShells.includes('cmd') ? 'PowerShell' : 'Command Prompt'
    terminalsCap = makeEntry(
      'terminals',
      'Interactive terminals',
      'limited',
      `Available shells: ${foundShells.join(', ')}. ${missing} was not detected.`
    )
  } else if (platform !== 'win32' && foundShells.length === 1 && foundShells[0] === 'sh') {
    terminalsCap = makeEntry(
      'terminals',
      'Interactive terminals',
      'limited',
      'Only /bin/sh was detected. Install bash or zsh for additional shell options.'
    )
  } else {
    terminalsCap = makeEntry(
      'terminals',
      'Interactive terminals',
      'available',
      `Available shells: ${foundShells.join(', ')}.`
    )
  }

  // 4. Terminal sandbox (tasks.cjs: Linux + /usr/bin/bwrap)
  let sandboxCap
  if (platform !== 'linux') {
    sandboxCap = makeEntry(
      'sandbox',
      'Terminal sandbox',
      'unavailable',
      `Isolated terminal sandboxing is currently implemented on Linux with bubblewrap (bwrap) and is not available on ${platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform}.`
    )
  } else {
    const hasBwrap = await isExecutable('/usr/bin/bwrap')
    let usernsDisabled = false
    try {
      const val = (await readFile('/proc/sys/kernel/unprivileged_userns_clone')).trim()
      if (val === '0') usernsDisabled = true
    } catch {
      // Sysctl file does not exist on kernels where userns is always enabled or controlled elsewhere.
    }
    if (!hasBwrap) {
      sandboxCap = makeEntry(
        'sandbox',
        'Terminal sandbox',
        'unavailable',
        'Bubblewrap (/usr/bin/bwrap) is not installed. Install bubblewrap using your system package manager to enable sandboxed terminals.'
      )
    } else if (usernsDisabled) {
      sandboxCap = makeEntry(
        'sandbox',
        'Terminal sandbox',
        'unavailable',
        'Bubblewrap is installed, but kernel unprivileged user namespaces are disabled.'
      )
    } else {
      sandboxCap = makeEntry(
        'sandbox',
        'Terminal sandbox',
        'available',
        'Bubblewrap (/usr/bin/bwrap) is available for isolated folder-workspace terminals.'
      )
    }
  }

  // 5. Developer tools (developer.cjs presets via execute_command)
  const foundDev = []
  const missingDev = []
  for (const tool of DEV_TOOLS) {
    if (await findBinary(tool)) foundDev.push(tool)
    else missingDev.push(tool)
  }
  let developerCap
  if (shellCap.status === 'unavailable') {
    developerCap = makeEntry(
      'developer',
      'Developer tools',
      'unavailable',
      'Developer presets require shell command execution, which is currently unavailable.'
    )
  } else if (foundDev.length === 0) {
    developerCap = makeEntry(
      'developer',
      'Developer tools',
      'unavailable',
      'No common developer CLIs (git, gh, npm, go, docker, psql, mysql) were found on PATH. Install the tools you need.'
    )
  } else if (missingDev.length > 0) {
    developerCap = makeEntry(
      'developer',
      'Developer tools',
      'limited',
      `Detected: ${foundDev.join(', ')}. Not on PATH: ${missingDev.join(', ')}.`
    )
  } else {
    developerCap = makeEntry(
      'developer',
      'Developer tools',
      'available',
      `All developer CLIs detected: ${foundDev.join(', ')}.`
    )
  }

  // 6. Scheduled automations (automation.cjs -> execute_command)
  const automationCap = shellCap.status === 'unavailable'
    ? makeEntry(
      'automation',
      'Scheduled automations',
      'unavailable',
      'Scheduled tasks require shell command execution, which is currently unavailable.',
      ['schedule']
    )
    : makeEntry(
      'automation',
      'Scheduled automations',
      'available',
      'In-app scheduled and file-triggered automations are ready.'
    )

  // 7. System monitor (system.cjs)
  let systemCap
  if (platform === 'linux') {
    const [lspci, nvidiaSmi] = await Promise.all([findBinary('lspci'), findBinary('nvidia-smi')])
    if (lspci || nvidiaSmi) {
      systemCap = makeEntry(
        'system',
        'System monitor',
        'available',
        'CPU, memory, disk, battery, and GPU telemetry are available.'
      )
    } else {
      systemCap = makeEntry(
        'system',
        'System monitor',
        'limited',
        'CPU, memory, disk, and battery metrics work, but neither lspci nor nvidia-smi was found for GPU detection.'
      )
    }
  } else if (platform === 'darwin') {
    const [profiler, pmset] = await Promise.all([
      isExecutable('/usr/sbin/system_profiler'),
      isExecutable('/usr/bin/pmset'),
    ])
    if (profiler && pmset) {
      systemCap = makeEntry(
        'system',
        'System monitor',
        'available',
        'CPU, memory, disk, battery, and GPU telemetry are available.'
      )
    } else {
      systemCap = makeEntry(
        'system',
        'System monitor',
        'limited',
        'Core CPU, memory, and disk metrics work; some macOS hardware utilities (system_profiler or pmset) are unavailable.'
      )
    }
  } else if (platform === 'win32') {
    const ps = await findBinary('powershell.exe')
    if (ps) {
      systemCap = makeEntry(
        'system',
        'System monitor',
        'available',
        'CPU, memory, disk, battery, and GPU telemetry are available.'
      )
    } else {
      systemCap = makeEntry(
        'system',
        'System monitor',
        'limited',
        'Core CPU, memory, and disk metrics work, but PowerShell was not found for battery and GPU queries.'
      )
    }
  } else {
    systemCap = makeEntry(
      'system',
      'System monitor',
      'limited',
      'Core CPU, memory, and disk metrics are available via Node builtins.'
    )
  }

  // 8. Built-in browser (browser.cjs: Electron BrowserWindow + session + display)
  const hasElectronBrowser = Boolean(electron && typeof electron.BrowserWindow === 'function')
  const browserCap = hasElectronBrowser && session !== 'headless'
    ? makeEntry(
      'browser',
      'Built-in browser',
      'available',
      'Isolated Electron browser tabs are available.'
    )
    : makeEntry(
      'browser',
      'Built-in browser',
      'unavailable',
      session === 'headless'
        ? 'No graphical display session was detected. Start PC Use inside a desktop session to use the built-in browser.'
        : 'Built-in browser requires the Electron desktop runtime.',
      ['browser']
    )

  // 9. Desktop capture: screen, clipboard & OCR (desktop.cjs)
  const hasElectronDesktop = Boolean(
    electron &&
    electron.desktopCapturer &&
    typeof electron.desktopCapturer.getSources === 'function' &&
    electron.screen &&
    typeof electron.screen.getAllDisplays === 'function' &&
    electron.clipboard &&
    typeof electron.clipboard.readText === 'function'
  )
  const hasTesseract = Boolean(await findBinary('tesseract'))
  let desktopCap
  if (!hasElectronDesktop || session === 'headless') {
    desktopCap = makeEntry(
      'desktop',
      'Screen, clipboard & OCR',
      'unavailable',
      session === 'headless'
        ? 'No graphical display session was detected. Screen capture, clipboard, and OCR require a desktop session.'
        : 'Screen capture, clipboard, and OCR require the Electron desktop runtime.',
      ['desktop']
    )
  } else {
    let macScreenStatus = null
    if (platform === 'darwin' && electron.systemPreferences && typeof electron.systemPreferences.getMediaAccessStatus === 'function') {
      try {
        macScreenStatus = electron.systemPreferences.getMediaAccessStatus('screen')
      } catch {
        macScreenStatus = null
      }
    }

    if (macScreenStatus === 'denied' || macScreenStatus === 'restricted') {
      desktopCap = makeEntry(
        'desktop',
        'Screen, clipboard & OCR',
        'limited',
        'Monitors and clipboard work, but macOS Screen Recording permission is denied. Enable Screen Recording in System Settings > Privacy & Security for screenshots and OCR.'
      )
    } else if (!hasTesseract) {
      const portalNote = session === 'wayland' ? ' Wayland screenshots require confirmation in the desktop portal.' : ''
      desktopCap = makeEntry(
        'desktop',
        'Screen, clipboard & OCR',
        'limited',
        `Monitors, screenshots, and clipboard are ready.${portalNote} Install tesseract to enable local OCR.`
      )
    } else if (session === 'wayland') {
      desktopCap = makeEntry(
        'desktop',
        'Screen, clipboard & OCR',
        'available',
        'Monitors, screenshots, clipboard, and local OCR (tesseract) are ready. Wayland screen capture uses the desktop portal.'
      )
    } else {
      desktopCap = makeEntry(
        'desktop',
        'Screen, clipboard & OCR',
        'available',
        'Monitors, screenshots, clipboard, and local OCR (tesseract) are ready.'
      )
    }
  }

  // 10. Desktop input & window control (input.cjs)
  let inputCap
  if (platform !== 'linux') {
    inputCap = makeEntry(
      'input',
      'System-wide input & windows',
      'unavailable',
      `System-wide desktop input requires Linux. Use Selected running apps in File access for targeted controls on ${platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform}.`,
      ['input']
    )
  } else if (session === 'headless') {
    // Only the dedicated launcher can recover a desktop from the user manager.
    let recovered
    if (deps.linuxSession || !deps.env) {
      try { recovered = await (deps.linuxSession || require('../desktop/linux-session.cjs').linuxSession)(env) } catch {}
    }
    inputCap = makeEntry(
      'input',
      'System-wide input & windows',
      recovered ? 'limited' : 'unavailable',
      recovered ? 'A local desktop is available for app and URL launches only.' : 'No graphical display session (X11 or Wayland) was detected.',
      ['input']
    )
  } else {
    // Check if at least one fixed launch alias binary is installed.
    let hasLaunchApp = false
    for (const candidates of Object.values(APP_ALIASES)) {
      for (const bin of candidates) {
        if (await findBinary(bin)) {
          hasLaunchApp = true
          break
        }
      }
      if (hasLaunchApp) break
    }

    if (session === 'x11') {
      const hasXdotool = Boolean(await findBinary('xdotool'))
      if (hasXdotool) {
        inputCap = makeEntry(
          'input',
          'System-wide input & windows',
          'available',
          'X11 pointer, keyboard, and window controls are ready via xdotool.'
        )
      } else if (hasLaunchApp) {
        inputCap = makeEntry(
          'input',
          'System-wide input & windows',
          'limited',
          'Only app launch is available. Install xdotool to enable X11 pointer, keyboard, and window controls.'
        )
      } else {
        inputCap = makeEntry(
          'input',
          'System-wide input & windows',
          'unavailable',
          'xdotool is not installed and no supported launch applications were found. Install xdotool for X11 desktop control.',
          ['input']
        )
      }
    } else {
      // Wayland session
      const [hasWtype, hasYdotool, hasHyprctl, hasSwaymsg] = await Promise.all([
        findBinary('wtype'),
        findBinary('ydotool'),
        env.HYPRLAND_INSTANCE_SIGNATURE ? findBinary('hyprctl') : Promise.resolve(null),
        env.SWAYSOCK ? findBinary('swaymsg') : Promise.resolve(null),
      ])
      const hasWinMgr = Boolean(hasHyprctl || hasSwaymsg)
      const availableParts = []
      const missingSteps = []

      if (hasYdotool) availableParts.push('pointer (ydotool)')
      else missingSteps.push('install ydotool with ydotoold access for pointer actions')

      if (hasWtype) availableParts.push('keyboard (wtype)')
      else missingSteps.push('install wtype for typing and shortcuts')

      if (hasHyprctl) availableParts.push('windows (hyprctl)')
      else if (hasSwaymsg) availableParts.push('windows (swaymsg)')
      else missingSteps.push('window listing/focus/close requires Hyprland (hyprctl) or Sway (swaymsg)')

      if (hasLaunchApp) availableParts.push('app launch')

      if (hasYdotool && hasWtype && hasWinMgr) {
        inputCap = makeEntry(
          'input',
          'System-wide input & windows',
          'available',
          `Wayland controls ready: ${availableParts.join(', ')}.`
        )
      } else if (availableParts.length > 0) {
        inputCap = makeEntry(
          'input',
          'System-wide input & windows',
          'limited',
          `Wayland available: ${availableParts.join(', ')}. Missing: ${missingSteps.join('; ')}.`
        )
      } else {
        inputCap = makeEntry(
          'input',
          'System-wide input & windows',
          'unavailable',
          `No supported Wayland input utilities were found (${missingSteps.join('; ')}).`,
          ['input']
        )
      }
    }
  }

  // 11. Tunnels & remote access (tunnel.cjs + main.cjs)
  const cloudflaredName = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
  const bundledCloudflared = await isExecutable(pathMod.join(binDir, cloudflaredName))
  const tunnelCap = bundledCloudflared
    ? makeEntry(
      'tunnels',
      'Remote access & tunnels',
      'available',
      'Temporary Quick Tunnel (cloudflared) and custom HTTPS relays are ready.'
    )
    : makeEntry(
      'tunnels',
      'Remote access & tunnels',
      'limited',
      'Local connections and custom HTTPS relays work, but bundled cloudflared is missing. Run "node tools/prepare-tunnel.cjs" or use a permanent HTTPS tunnel.'
    )

  // 12. Updates (main.cjs checkUpdate + shell.openExternal)
  const hasOpenExternal = Boolean(electron && electron.shell && typeof electron.shell.openExternal === 'function')
  let updatesCap
  if (!hasFetch) {
    updatesCap = makeEntry(
      'updates',
      'App updates',
      'unavailable',
      'Built-in HTTP fetch is unavailable in this runtime; check GitHub Releases manually for updates.'
    )
  } else if (!hasOpenExternal) {
    updatesCap = makeEntry(
      'updates',
      'App updates',
      'limited',
      'Release checks work via HTTPS, but opening installer downloads requires the Electron desktop shell.'
    )
  } else {
    updatesCap = makeEntry(
      'updates',
      'App updates',
      'available',
      'Update checks against GitHub Releases and browser download links are ready.'
    )
  }

  // App-specific actions use accessibility APIs independently of global input tools.
  const selectedHelper = {linux:'input-linux.py',win32:'input-win.ps1',darwin:'input-mac'}[platform]
  let selectedReady = false
  if (selectedHelper && session !== 'headless') {
    const file = pathMod.join(binDir, selectedHelper)
    if (platform === 'darwin') selectedReady = await isExecutable(file)
    else {
      const interpreter = platform === 'linux' ? 'python3' : 'powershell.exe'
      selectedReady = !!(await findBinary(interpreter)) && await readFile(file).then(()=>true,()=>false)
    }
  }
  const appHint = platform === 'linux' ? 'Requires a graphical session, Python 3, PyGObject and AT-SPI.'
    : platform === 'win32' ? 'Requires Windows PowerShell and UI Automation. Local script policy applies.'
    : 'Requires macOS Accessibility permission and controls with unique accessibility identifiers.'
  const selectedApps = makeEntry('selectedApps','Selected running apps',selectedReady?'limited':'unavailable',
    (selectedReady?'Only controls exposed by the app can be used. ':'Helper or runtime unavailable. ')+appHint+
    ' Check File access → Selected running apps → List running apps.')
  return [
    filesCap,
    shellCap,
    terminalsCap,
    sandboxCap,
    developerCap,
    automationCap,
    systemCap,
    browserCap,
    desktopCap,
    inputCap,
    selectedApps,
    tunnelCap,
    updatesCap,
  ]
}

function cloneResult(list) {
  return list.map(item => ({ ...item, tools: [...item.tools] }))
}

function hasCustomDeps(options) {
  if (!options || typeof options !== 'object') return false
  for (const key of Object.keys(options)) {
    if (key !== 'refresh' && key !== 'electron' && key !== 'binDir') return true
  }
  return false
}

async function detectCapabilities(options = {}) {
  const custom = hasCustomDeps(options)
  if (custom) {
    return probeAll(options)
  }

  const now = Date.now()
  if (!options.refresh && cache && now - cache.at < CACHE_TTL_MS) {
    return cloneResult(cache.list)
  }

  if (!options.refresh && inFlight) {
    return cloneResult(await inFlight)
  }

  const run = probeAll(options).then(list => {
    cache = { list, at: Date.now() }
    return list
  })
  inFlight = run
  try {
    return cloneResult(await run)
  } finally {
    if (inFlight === run) inFlight = null
  }
}

async function refreshCapabilities(options = {}) {
  return detectCapabilities({ ...options, refresh: true })
}

function clearCache() {
  cache = null
  inFlight = null
}

module.exports = {
  detectCapabilities,
  refreshCapabilities,
  clearCache,
  _internal: {
    FILE_OPS,
    DEV_TOOLS,
    CACHE_TTL_MS,
    getDisplaySession,
    defaultBinDir,
    probeAll,
  },
}
