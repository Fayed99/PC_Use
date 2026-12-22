'use strict'

const { execFile } = require('node:child_process')

const ACTIONS = new Set([
  'move',
  'click',
  'scroll',
  'drag',
  'type',
  'shortcut',
  'windows',
  'focus',
  'close',
  'launch',
])

const MAX_COORD = 32768
const MAX_DELTA = 50
const MAX_TEXT_LEN = 1024
const MAX_KEYS = 6
const MAX_WINDOWS = 50
const CMD_TIMEOUT_MS = 5000
const CMD_MAX_BUFFER = 256 * 1024
const {webURL,launchEnv,detached}=require('./launch.cjs')

const BUTTON_X11 = { left: '1', middle: '2', right: '3' }
const BUTTON_YDOTOOL = { left: '0xC0', middle: '0xC2', right: '0xC1' }
const BUTTON_YDOTOOL_DOWN = { left: '0x40', middle: '0x42', right: '0x41' }
const BUTTON_YDOTOOL_UP = { left: '0x80', middle: '0x82', right: '0x81' }

const KEY_MAP = {
  ctrl: { x11: 'ctrl', wtypeMod: 'ctrl' },
  control: { x11: 'ctrl', wtypeMod: 'ctrl' },
  alt: { x11: 'alt', wtypeMod: 'alt' },
  shift: { x11: 'shift', wtypeMod: 'shift' },
  super: { x11: 'super', wtypeMod: 'logo' },
  meta: { x11: 'super', wtypeMod: 'logo' },
  cmd: { x11: 'super', wtypeMod: 'logo' },
  win: { x11: 'super', wtypeMod: 'logo' },
  enter: { x11: 'Return', wtypeKey: 'Return' },
  return: { x11: 'Return', wtypeKey: 'Return' },
  esc: { x11: 'Escape', wtypeKey: 'Escape' },
  escape: { x11: 'Escape', wtypeKey: 'Escape' },
  tab: { x11: 'Tab', wtypeKey: 'Tab' },
  space: { x11: 'space', wtypeKey: 'space' },
  backspace: { x11: 'BackSpace', wtypeKey: 'BackSpace' },
  delete: { x11: 'Delete', wtypeKey: 'Delete' },
  up: { x11: 'Up', wtypeKey: 'Up' },
  down: { x11: 'Down', wtypeKey: 'Down' },
  left: { x11: 'Left', wtypeKey: 'Left' },
  right: { x11: 'Right', wtypeKey: 'Right' },
  home: { x11: 'Home', wtypeKey: 'Home' },
  end: { x11: 'End', wtypeKey: 'End' },
  pageup: { x11: 'Page_Up', wtypeKey: 'Page_Up' },
  pagedown: { x11: 'Page_Down', wtypeKey: 'Page_Down' },
}

const APP_ALIASES = Object.freeze({
  ...Object.fromEntries(['firefox','thunar','nautilus','dolphin','code','gedit','kate','mousepad','mpv','vlc'].map(name=>[name,Object.freeze([name])])),
  media: Object.freeze(['vlc','mpv','totem','celluloid','haruna','parole']),
  browser: Object.freeze(['firefox', 'chromium', 'google-chrome', 'brave']),
  terminal: Object.freeze(['x-terminal-emulator', 'gnome-terminal', 'konsole', 'alacritty', 'kitty', 'foot', 'xterm']),
  files: Object.freeze(['nautilus', 'dolphin', 'thunar', 'nemo', 'pcmanfm']),
  editor: Object.freeze(['code', 'gedit', 'kate', 'mousepad', 'gnome-text-editor']),
  calculator: Object.freeze(['gnome-calculator', 'kcalc', 'galculator', 'xcalc']),
  settings: Object.freeze(['gnome-control-center', 'systemsettings', 'xfce4-settings-manager']),
})

function validateCoord(value, name) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < -MAX_COORD || value > MAX_COORD) {
    throw Error(`Invalid ${name}: expected integer between ${-MAX_COORD} and ${MAX_COORD}.`)
  }
  return value
}

function validateButton(button) {
  const b = button === undefined || button === null ? 'left' : String(button).toLowerCase()
  if (!Object.prototype.hasOwnProperty.call(BUTTON_X11, b)) {
    throw Error(`Invalid button: expected left, middle, or right.`)
  }
  return b
}

function validateDelta(delta) {
  if (typeof delta !== 'number' || !Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_DELTA) {
    throw Error(`Invalid delta: expected non-zero integer between ${-MAX_DELTA} and ${MAX_DELTA}.`)
  }
  return delta
}

function validateText(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT_LEN) {
    throw Error(`Invalid text: expected non-empty string up to ${MAX_TEXT_LEN} characters.`)
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
    throw Error('Invalid text: control characters are not allowed.')
  }
  return text
}

function validateKeys(keys) {
  const raw = Array.isArray(keys)
    ? keys
    : typeof keys === 'string' && keys.trim()
      ? keys.split('+')
      : null
  if (!raw || raw.length === 0 || raw.length > MAX_KEYS) {
    throw Error(`Invalid keys: expected 1 to ${MAX_KEYS} key names.`)
  }
  const parsed = []
  for (const item of raw) {
    if (typeof item !== 'string') throw Error('Invalid keys: each key must be a string.')
    const token = item.trim().toLowerCase()
    if (!token) throw Error('Invalid keys: empty key name.')
    if (Object.prototype.hasOwnProperty.call(KEY_MAP, token)) {
      parsed.push({ token, ...KEY_MAP[token] })
    } else if (/^f([1-9]|1[0-2])$/.test(token)) {
      const fn = token.toUpperCase()
      parsed.push({ token, x11: fn, wtypeKey: fn })
    } else if (/^[a-z0-9]$/.test(token)) {
      parsed.push({ token, x11: token, wtypeKey: token })
    } else {
      throw Error(`Unsupported key in shortcut: ${item}`)
    }
  }
  return parsed
}

function allowedKeys(keys) {
  const parsed=validateKeys(keys)
  const names=parsed.map(k=>k.x11)
  if(names.includes('super')||names.includes('alt')||names.includes('F12')&&names.includes('ctrl')&&names.includes('shift')){
    throw Error('System shortcuts with Super, Alt or the emergency chord are blocked.')
  }
  return parsed
}

function validateWindowId(windowId) {
  const id = typeof windowId === 'number' && Number.isInteger(windowId) && windowId >= 0
    ? String(windowId)
    : typeof windowId === 'string'
      ? windowId.trim()
      : ''
  if (!id || id.startsWith('-') || !/^[a-zA-Z0-9:_-]{1,64}$/.test(id)) {
    throw Error('Invalid windowId.')
  }
  return id
}

function validateAppAlias(app) {
  if (typeof app !== 'string') {
    throw Error(`Invalid app alias. Allowed aliases: ${Object.keys(APP_ALIASES).join(', ')}.`)
  }
  const alias = app.trim().toLowerCase()
  if (!Object.prototype.hasOwnProperty.call(APP_ALIASES, alias)) {
    throw Error(`Unsupported app alias "${app}". Allowed aliases: ${Object.keys(APP_ALIASES).join(', ')}.`)
  }
  return alias
}

function getSession(deps = {}) {
  const platform = deps.platform || process.platform
  const env = deps.env || process.env
  if (platform !== 'linux') {
    throw Error(`Desktop input control is only supported on Linux (current platform: ${platform}).`)
  }
  if (env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY)) {
    return 'wayland'
  }
  if (Boolean(env.DISPLAY)) {
    return 'x11'
  }
  throw Error('No active graphical display session (X11 or Wayland) detected.')
}

function makeAbortError() {
  return Object.assign(Error('Input action aborted.'), { name: 'AbortError', code: 'ABORT_ERR' })
}

function isAbortError(err, signal) {
  return Boolean(
    (signal && signal.aborted) ||
    (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'))
  )
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    throw makeAbortError()
  }
}

function defaultRunFile(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    if (options.signal && options.signal.aborted) {
      return reject(makeAbortError())
    }
    try {
      execFile(
        file,
        args,
        {
          timeout: options.timeout ?? CMD_TIMEOUT_MS,
          maxBuffer: options.maxBuffer ?? CMD_MAX_BUFFER,
          signal: options.signal,
          windowsHide: true,
          encoding: 'utf8',
        },
        (err, stdout, stderr) => {
          if (err) {
            err.stdout = stdout
            err.stderr = stderr
            return reject(err)
          }
          resolve(typeof stdout === 'string' ? stdout : '')
        }
      )
    } catch (err) {
      reject(err)
    }
  })
}

async function execUtility(run, bin, args, missingHint, options = {}) {
  const signal = options.signal
  throwIfAborted(signal)
  try {
    return await run(bin, args, signal ? { signal } : {})
  } catch (err) {
    if (isAbortError(err, signal)) {
      throw makeAbortError()
    }
    if (err && err.code === 'ENOENT') {
      throw Error(missingHint || `Required native utility "${bin}" is not installed.`)
    }
    if (err && (err.killed || err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM')) {
      throw Error(`Command "${bin}" timed out.`)
    }
    const detail = String(err && (err.stderr || err.stdout || err.message) ? (err.stderr || err.stdout || err.message) : '').trim()
    if (/permission denied|cannot open|uinput|ydotoold/i.test(detail)) {
      throw Error(`Native utility "${bin}" lacks required system permissions or daemon access.`)
    }
    throw Error(`Native utility "${bin}" failed${detail ? ': ' + detail.slice(0, 160) : ''}.`)
  }
}

const HYPR_LUA_HINT = /hl\.dispatch|dispatch in lua|expected near/i
const HYPR_NOT_FOUND = /window not found|no such window/i

function hyprAddressSelector(id) {
  const normalized = id.startsWith('address:') ? id : `address:${id}`
  if (!/^address:[a-zA-Z0-9_-]{1,64}$/.test(normalized)) {
    throw Error('Invalid Hyprland window address.')
  }
  return normalized
}

async function hyprDispatch(run, legacyArgs, luaExpr, opts = {}) {
  let out
  try {
    out = await execUtility(run, 'hyprctl', ['dispatch', ...legacyArgs], 'hyprctl is not installed.', opts)
  } catch (err) {
    if (isAbortError(err, opts.signal) || !HYPR_LUA_HINT.test(err.message)) throw err
    out = await execUtility(run, 'hyprctl', ['dispatch', luaExpr], 'hyprctl is not installed.', opts)
  }
  if (HYPR_NOT_FOUND.test(out)) {
    throw Error('Target window was not found.')
  }
  if (/^\s*error:/im.test(out)) {
    throw Error('Native utility "hyprctl" failed: ' + out.trim().slice(0, 160))
  }
  return out
}

function findFocusedSwayWindow(node) {
  if (!node || typeof node !== 'object') return null
  if ((node.type === 'con' || node.type === 'floating_con') && node.focused === true && node.pid) {
    return node
  }
  const children = [...(Array.isArray(node.nodes) ? node.nodes : []), ...(Array.isArray(node.floating_nodes) ? node.floating_nodes : [])]
  for (const child of children) {
    const found = findFocusedSwayWindow(child)
    if (found) return found
  }
  return null
}

function windowsPowerShellPath(env = process.env) {
  const root = typeof env.SystemRoot === 'string' && env.SystemRoot.trim() ? env.SystemRoot.trim() : 'C:\\Windows'
  return `${root.replace(/[\\/]+$/, '')}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
}

async function captureActiveWindow(deps = {}) {
  const platform = deps.platform || process.platform
  const env = deps.env || process.env
  const run = deps.runFile || defaultRunFile
  const ownPid = deps.ownPid ?? process.pid
  const opts = { timeout: 1500 }
  try {
    if (platform === 'win32') {
      const script = [
        'Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;public static class PcUseWinFocus{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr hWnd,out uint pid);}\'',
        '$h=[PcUseWinFocus]::GetForegroundWindow()',
        'if($h -ne [IntPtr]::Zero){$p=0;[void][PcUseWinFocus]::GetWindowThreadProcessId($h,[ref]$p);Write-Output "$($h.ToInt64()):$p"}',
      ].join('; ')
      const out = String(await run(windowsPowerShellPath(env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], opts)).trim()
      const m = /^(-?\d{1,20}):(\d{1,10})$/.exec(out)
      if (!m || m[1] === '0' || Number(m[2]) === ownPid) return null
      return { backend: 'win32', id: m[1] }
    }
    if (platform === 'darwin') {
      const jxa = 'ObjC.import("AppKit"); const a = $.NSWorkspace.sharedWorkspace.frontmostApplication; a ? String(a.processIdentifier) : "";'
      const out = String(await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa], opts)).trim()
      if (!/^\d{1,10}$/.test(out) || Number(out) === ownPid) return null
      return { backend: 'darwin', id: out }
    }
    if (platform !== 'linux') return null
    if (env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY)) {
      if (env.HYPRLAND_INSTANCE_SIGNATURE) {
        const out = await run('hyprctl', ['activewindow', '-j'], opts)
        const parsed = JSON.parse(out)
        const id = typeof parsed?.address === 'string' ? parsed.address.trim() : ''
        if (!id || id === '0x0' || parsed?.pid === ownPid || String(parsed?.class || '').toLowerCase() === 'pc-use') {
          return null
        }
        return { backend: 'hyprland', id: validateWindowId(id) }
      }
      if (env.SWAYSOCK) {
        const out = await run('swaymsg', ['-t', 'get_tree'], opts)
        const focused = findFocusedSwayWindow(JSON.parse(out))
        if (!focused || focused.pid === ownPid || String(focused.app_id || '').toLowerCase() === 'pc-use') {
          return null
        }
        const id = String(focused.id)
        return /^\d+$/.test(id) ? { backend: 'sway', id } : null
      }
      return null
    }
    if (Boolean(env.DISPLAY)) {
      const id = String(await run('xdotool', ['getactivewindow'], opts)).trim()
      if (!/^\d+$/.test(id)) return null
      try {
        const pid = String(await run('xdotool', ['getwindowpid', '--', id], opts)).trim()
        if (pid && Number(pid) === ownPid) return null
      } catch {
        // Proceed if window has no _NET_WM_PID property.
      }
      return { backend: 'x11', id }
    }
  } catch {
    return null
  }
  return null
}

async function restoreActiveWindow(token, deps = {}) {
  if (!token || typeof token !== 'object' || typeof token.id !== 'string') return false
  const platform = deps.platform || process.platform
  const env = deps.env || process.env
  const run = deps.runFile || defaultRunFile
  const opts = { signal: deps.signal }
  try {
    if (platform === 'win32' && token.backend === 'win32') {
      if (!/^-?\d{1,20}$/.test(token.id) || token.id === '0') return false
      const script = [
        'Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;public static class PcUseWinFocus{[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr hWnd);[DllImport("user32.dll")]public static extern bool IsIconic(IntPtr hWnd);[DllImport("user32.dll")]public static extern bool ShowWindow(IntPtr hWnd,int nCmdShow);}\'',
        `$h=[IntPtr]::new(${token.id})`,
        'if([PcUseWinFocus]::IsIconic($h)){[void][PcUseWinFocus]::ShowWindow($h,9)}',
        'if([PcUseWinFocus]::SetForegroundWindow($h)){Write-Output "ok"}',
      ].join('; ')
      const out = String(await run(windowsPowerShellPath(env), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { timeout: 2000, ...opts })).trim()
      return out === 'ok'
    }
    if (platform === 'darwin' && token.backend === 'darwin') {
      if (!/^\d{1,10}$/.test(token.id)) return false
      const jxa = `ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${token.id}); a && a.activateWithOptions($.NSApplicationActivateIgnoringOtherApps) ? "ok" : "";`
      const out = String(await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa], { timeout: 2000, ...opts })).trim()
      return out === 'ok'
    }
    if (platform !== 'linux') return false
    const id = validateWindowId(token.id)
    if (token.backend === 'hyprland') {
      const selector = hyprAddressSelector(id)
      await hyprDispatch(run, ['focuswindow', selector], `hl.dsp.focus({ window = "${selector}" })`, opts)
      return true
    }
    if (token.backend === 'sway') {
      if (!/^\d+$/.test(id)) return false
      await execUtility(run, 'swaymsg', [`[con_id=${id}]`, 'focus'], 'swaymsg is not installed.', opts)
      return true
    }
    if (token.backend === 'x11') {
      if (!/^\d+$/.test(id)) return false
      await execUtility(run, 'xdotool', ['windowactivate', '--sync', '--', id], 'xdotool is not installed.', opts)
      return true
    }
  } catch {
    return false
  }
  return false
}

function collectSwayWindows(node, out) {
  if (!node || typeof node !== 'object' || out.length >= MAX_WINDOWS) return
  if ((node.type === 'con' || node.type === 'floating_con') && typeof node.name === 'string' && node.pid) {
    out.push({ id: String(node.id), title: node.name })
  }
  const children = [...(Array.isArray(node.nodes) ? node.nodes : []), ...(Array.isArray(node.floating_nodes) ? node.floating_nodes : [])]
  for (const child of children) {
    if (out.length >= MAX_WINDOWS) break
    collectSwayWindows(child, out)
  }
}

async function handleX11(args, run, signal) {
  const { action } = args
  const hint = 'X11 input control requires xdotool, which is not installed.'
  const opts = { signal }

  switch (action) {
    case 'move': {
      const x = validateCoord(args.x, 'x')
      const y = validateCoord(args.y, 'y')
      await execUtility(run, 'xdotool', ['mousemove', '--sync', '--', String(x), String(y)], hint, opts)
      return { ok: true, action, x, y }
    }
    case 'click': {
      const button = validateButton(args.button)
      const hasCoords = args.x !== undefined || args.y !== undefined
      if (hasCoords) {
        const x = validateCoord(args.x, 'x')
        const y = validateCoord(args.y, 'y')
        await execUtility(run, 'xdotool', ['mousemove', '--sync', '--', String(x), String(y)], hint, opts)
      }
      await execUtility(run, 'xdotool', ['click', '--', BUTTON_X11[button]], hint, opts)
      return { ok: true, action, button }
    }
    case 'scroll': {
      const delta = validateDelta(args.delta)
      const hasCoords = args.x !== undefined || args.y !== undefined
      if (hasCoords) {
        const x = validateCoord(args.x, 'x')
        const y = validateCoord(args.y, 'y')
        await execUtility(run, 'xdotool', ['mousemove', '--sync', '--', String(x), String(y)], hint, opts)
      }
      const wheelBtn = delta > 0 ? '5' : '4'
      const repeat = String(Math.abs(delta))
      await execUtility(run, 'xdotool', ['click', '--repeat', repeat, '--delay', '20', '--', wheelBtn], hint, opts)
      return { ok: true, action, delta }
    }
    case 'drag': {
      const x = validateCoord(args.x, 'x')
      const y = validateCoord(args.y, 'y')
      const toX = validateCoord(args.toX, 'toX')
      const toY = validateCoord(args.toY, 'toY')
      const button = validateButton(args.button)
      const btn = BUTTON_X11[button]
      throwIfAborted(signal)
      try {
        await execUtility(
          run,
          'xdotool',
          [
            'mousemove', '--sync', '--', String(x), String(y),
            'mousedown', btn,
            'mousemove', '--sync', '--', String(toX), String(toY),
            'mouseup', btn,
          ],
          hint,
          opts
        )
      } catch (err) {
        try {
          await execUtility(run, 'xdotool', ['mouseup', '--', btn], hint)
        } catch {
          // Best-effort release must not mask the original error.
        }
        throw err
      }
      return { ok: true, action, x, y, toX, toY, button }
    }
    case 'type': {
      const text = validateText(args.text)
      await execUtility(run, 'xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', text], hint, opts)
      return { ok: true, action, length: text.length }
    }
    case 'shortcut': {
      const parsed = allowedKeys(args.keys)
      const combo = parsed.map(k => k.x11).join('+')
      await execUtility(run, 'xdotool', ['key', '--clearmodifiers', '--', combo], hint, opts)
      return { ok: true, action, keys: parsed.map(k => k.token) }
    }
    case 'windows': {
      let out = ''
      try {
        out = await execUtility(run, 'xdotool', ['search', '--onlyvisible', '--name', ''], hint, opts)
      } catch (err) {
        if (isAbortError(err, signal)) throw makeAbortError()
        // xdotool search exits with code 1 when no windows match.
        if (!/failed/.test(err.message)) throw err
        return { windows: [] }
      }
      const ids = out
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(s => /^\d+$/.test(s))
        .slice(0, MAX_WINDOWS)
      const windows = []
      for (const id of ids) {
        throwIfAborted(signal)
        try {
          const title = (await run('xdotool', ['getwindowname', '--', id], signal ? { signal } : {})).trim()
          windows.push({ id, title })
        } catch (err) {
          if (isAbortError(err, signal)) throw makeAbortError()
          // Window closed between search and query.
        }
      }
      return { windows }
    }
    case 'focus': {
      const id = validateWindowId(args.windowId)
      await execUtility(run, 'xdotool', ['windowactivate', '--sync', '--', id], hint, opts)
      return { ok: true, action, windowId: id }
    }
    case 'close': {
      const id = validateWindowId(args.windowId)
      await execUtility(run, 'xdotool', ['windowclose', '--', id], hint, opts)
      return { ok: true, action, windowId: id }
    }
    default:
      throw Error(`Unsupported input action: ${String(action)}`)
  }
}

async function handleWayland(args, run, env, signal) {
  const { action } = args
  const ydotoolHint = 'Wayland pointer control requires ydotool (and user-authorized ydotoold), which is unavailable.'
  const wtypeHint = 'Wayland keyboard input requires wtype, which is not installed.'
  const opts = { signal }

  switch (action) {
    case 'move': {
      const x = validateCoord(args.x, 'x')
      const y = validateCoord(args.y, 'y')
      await execUtility(run, 'ydotool', ['mousemove', '--absolute', '-x', String(x), '-y', String(y)], ydotoolHint, opts)
      return { ok: true, action, x, y }
    }
    case 'click': {
      const button = validateButton(args.button)
      const hasCoords = args.x !== undefined || args.y !== undefined
      if (hasCoords) {
        const x = validateCoord(args.x, 'x')
        const y = validateCoord(args.y, 'y')
        await execUtility(run, 'ydotool', ['mousemove', '--absolute', '-x', String(x), '-y', String(y)], ydotoolHint, opts)
      }
      await execUtility(run, 'ydotool', ['click', BUTTON_YDOTOOL[button]], ydotoolHint, opts)
      return { ok: true, action, button }
    }
    case 'scroll': {
      const delta = validateDelta(args.delta)
      const hasCoords = args.x !== undefined || args.y !== undefined
      if (hasCoords) {
        const x = validateCoord(args.x, 'x')
        const y = validateCoord(args.y, 'y')
        await execUtility(run, 'ydotool', ['mousemove', '--absolute', '-x', String(x), '-y', String(y)], ydotoolHint, opts)
      }
      // ydotool wheel: positive is up, negative is down; invert from DOM deltaY convention.
      await execUtility(run, 'ydotool', ['mousemove', '-w', '--', '0', String(-delta)], ydotoolHint, opts)
      return { ok: true, action, delta }
    }
    case 'drag': {
      const x = validateCoord(args.x, 'x')
      const y = validateCoord(args.y, 'y')
      const toX = validateCoord(args.toX, 'toX')
      const toY = validateCoord(args.toY, 'toY')
      const button = validateButton(args.button)
      await execUtility(run, 'ydotool', ['mousemove', '--absolute', '-x', String(x), '-y', String(y)], ydotoolHint, opts)
      let held = false
      let failed = false
      try {
        throwIfAborted(signal)
        held = true
        await execUtility(run, 'ydotool', ['click', BUTTON_YDOTOOL_DOWN[button]], ydotoolHint, opts)
        await execUtility(run, 'ydotool', ['mousemove', '--absolute', '-x', String(toX), '-y', String(toY)], ydotoolHint, opts)
      } catch (err) {
        failed = true
        throw err
      } finally {
        if (held) {
          try {
            await execUtility(run, 'ydotool', ['click', BUTTON_YDOTOOL_UP[button]], ydotoolHint)
          } catch (releaseErr) {
            if (!failed) throw releaseErr
          }
        }
      }
      throwIfAborted(signal)
      return { ok: true, action, x, y, toX, toY, button }
    }
    case 'type': {
      const text = validateText(args.text)
      await execUtility(run, 'wtype', ['--', text], wtypeHint, opts)
      return { ok: true, action, length: text.length }
    }
    case 'shortcut': {
      const parsed = allowedKeys(args.keys)
      const mods = parsed.filter(k => k.wtypeMod).map(k => k.wtypeMod)
      const keys = parsed.filter(k => !k.wtypeMod).map(k => k.wtypeKey)
      if (keys.length === 0) {
        throw Error('Shortcut must include at least one non-modifier key.')
      }
      const wArgs = []
      for (const m of mods) wArgs.push('-M', m)
      for (const k of keys) wArgs.push('-k', k)
      for (const m of [...mods].reverse()) wArgs.push('-m', m)
      await execUtility(run, 'wtype', wArgs, wtypeHint, opts)
      return { ok: true, action, keys: parsed.map(k => k.token) }
    }
    case 'windows': {
      if (env.HYPRLAND_INSTANCE_SIGNATURE) {
        const out = await execUtility(run, 'hyprctl', ['clients', '-j'], 'hyprctl is not installed.', opts)
        let parsed
        try {
          parsed = JSON.parse(out)
        } catch {
          throw Error('Could not parse hyprctl window list.')
        }
        const list = Array.isArray(parsed) ? parsed : []
        return {
          windows: list.slice(0, MAX_WINDOWS).map(w => ({
            id: String(w.address || ''),
            title: String(w.title || ''),
          })).filter(w => w.id),
        }
      }
      if (env.SWAYSOCK) {
        const out = await execUtility(run, 'swaymsg', ['-t', 'get_tree'], 'swaymsg is not installed.', opts)
        let tree
        try {
          tree = JSON.parse(out)
        } catch {
          throw Error('Could not parse swaymsg window tree.')
        }
        const windows = []
        collectSwayWindows(tree, windows)
        return { windows }
      }
      throw Error('Wayland window listing requires a supported compositor utility (hyprctl or swaymsg).')
    }
    case 'focus': {
      const id = validateWindowId(args.windowId)
      if (env.HYPRLAND_INSTANCE_SIGNATURE) {
        const selector = hyprAddressSelector(id)
        await hyprDispatch(run, ['focuswindow', selector], `hl.dsp.focus({ window = "${selector}" })`, opts)
        return { ok: true, action, windowId: id }
      }
      if (env.SWAYSOCK) {
        if (!/^\d+$/.test(id)) throw Error('Invalid Sway windowId: expected numeric container ID.')
        await execUtility(run, 'swaymsg', [`[con_id=${id}]`, 'focus'], 'swaymsg is not installed.', opts)
        return { ok: true, action, windowId: id }
      }
      throw Error('Wayland window focus requires a supported compositor utility (hyprctl or swaymsg).')
    }
    case 'close': {
      const id = validateWindowId(args.windowId)
      if (env.HYPRLAND_INSTANCE_SIGNATURE) {
        const selector = hyprAddressSelector(id)
        await hyprDispatch(run, ['closewindow', selector], `hl.dsp.window.close({ window = "${selector}" })`, opts)
        return { ok: true, action, windowId: id }
      }
      if (env.SWAYSOCK) {
        if (!/^\d+$/.test(id)) throw Error('Invalid Sway windowId: expected numeric container ID.')
        await execUtility(run, 'swaymsg', [`[con_id=${id}]`, 'kill'], 'swaymsg is not installed.', opts)
        return { ok: true, action, windowId: id }
      }
      throw Error('Wayland window close requires a supported compositor utility (hyprctl or swaymsg).')
    }
    default:
      throw Error(`Unsupported input action: ${String(action)}`)
  }
}

async function handleLaunch(args, deps = {}) {
  const alias = validateAppAlias(args.app)
  const url = args.url === undefined ? undefined : webURL(args.url)
  if (url && !['browser','firefox'].includes(alias)) throw Error('Only browser and firefox accept a URL.')
  const candidates = url && alias==='browser' ? ['xdg-open','gio',...APP_ALIASES.browser] : APP_ALIASES[alias]
  const signal = deps.signal
  const warn = deps.warn || console.warn
  const host = deps.env || process.env
  let session
  try {
    const detect = deps.session || require('./linux-session.cjs').linuxSession
    session = await detect(host)
  } catch {
    warn('[desktop launch] '+alias+': no verified local graphical session')
    throw Error('No verified active Linux desktop. Sign in locally and check the X11 or Wayland session.')
  }
  const env = launchEnv(host,session)
  for (const binary of candidates) {
    throwIfAborted(signal)
    const argv = url ? (binary==='gio'?['open',url]:[url]) : binary==='mpv'?['--idle=yes','--force-window=yes']:[]
    try {
      await (deps.spawnApp || detached)(binary,{signal,env,args:argv})
      return { ok:true, action:'launch', app:alias, binary }
    } catch (err) {
      if (isAbortError(err,signal)) throw makeAbortError()
      if (err.code==='ENOENT') continue
      const reason = err.code==='EXIT'&&Number.isInteger(err.exitCode)?'exit '+err.exitCode:err.code==='EACCES'?'permission denied':'startup failed'
      warn('[desktop launch] '+binary+' ('+(env.WAYLAND_DISPLAY?'Wayland':'X11')+'): '+reason)
      if (binary==='xdg-open'||binary==='gio') continue
      throw Error('Failed to launch '+binary+': '+reason+'. Check the desktop session and application installation.')
    }
  }
  warn('[desktop launch] '+alias+': no available handler')
  throw Error('No installed application found for alias "'+alias+'".')
}

async function input(args = {}, deps = {}) {
  if (!args || typeof args !== 'object') {
    throw Error('Provide an arguments object with an action.')
  }
  if (typeof args.action !== 'string' || !ACTIONS.has(args.action)) {
    throw Error(`Unsupported input action: ${String(args.action)}`)
  }

  throwIfAborted(deps.signal)
  if (args.action === 'launch' && (deps.platform || process.platform)==='linux') return handleLaunch(args,deps)
  const session = getSession(deps)

  const run = deps.runFile || defaultRunFile
  const env = deps.env || process.env

  if (session === 'x11') {
    return handleX11(args, run, deps.signal)
  }
  return handleWayland(args, run, env, deps.signal)
}

// Only summarize explicit tool requests. Never serialize input text, form values,
// arbitrary selectors, window titles or utility errors into the activity file.
function auditInput(op, args) {
  const hidden = value => {
    if (typeof value !== 'string') return 'text hidden'
    const count = Array.from(value).length
    return count + (count === 1 ? ' character hidden' : ' characters hidden')
  }
  if (op === 'terminal_input') return 'Terminal input · ' + hidden(args.input) + (args.eof ? ' · EOF' : '')
  const { action } = args
  if (op === 'browser') {
    if (action === 'fill') return 'Browser fill · ' + hidden(args.value)
    if (action === 'click' || action === 'submit') return 'Browser ' + action
  }
  if (op === 'input' && action === 'inspect') return 'Inspect app controls'
  if (op !== 'input' || !ACTIONS.has(action)) return
  const title = s => s[0].toUpperCase() + s.slice(1)
  const point = (x, y) => '(' + validateCoord(x, 'x') + ', ' + validateCoord(y, 'y') + ')'
  const position = () => args.x === undefined && args.y === undefined ? 'current pointer' : point(args.x, args.y)
  try {
    switch (action) {
      case 'click': return title(validateButton(args.button)) + ' click at ' + position()
      case 'move': return 'Move to ' + point(args.x, args.y)
      case 'drag': return title(validateButton(args.button)) + ' drag from ' + point(args.x, args.y) + ' to ' + point(args.toX, args.toY)
      case 'scroll': {
        const delta = validateDelta(args.delta)
        return 'Scroll ' + (delta < 0 ? 'up ' : 'down ') + Math.abs(delta) + ' at ' + position()
      }
      case 'type': return 'Type · ' + hidden(args.text)
      case 'shortcut': {
        const keys = validateKeys(args.keys)
        const printable = keys.filter(k => /^[a-z0-9]$/.test(k.token))
        const chord = keys.some(k => k.wtypeMod && k.token !== 'shift')
        const redact = printable.length > 1 || !chord
        const names = keys.filter(k => !redact || !printable.includes(k)).map(k => title(k.token))
        if (redact && printable.length) names.push(printable.length + (printable.length === 1 ? ' printable key hidden' : ' printable keys hidden'))
        return 'Shortcut · ' + names.join(' + ')
      }
      case 'windows': return 'List windows'
      case 'focus': case 'close': return title(action) + ' window'
      case 'launch': return 'Launch ' + validateAppAlias(args.app) + (args.url ? ' · web URL hidden' : '')
    }
  } catch {
    return title(action) + ' · invalid parameters'
  }
}

module.exports = {
  input, auditInput, captureActiveWindow, restoreActiveWindow,
  _internal: {
    ACTIONS,
    APP_ALIASES,
    MAX_COORD,
    MAX_DELTA,
    MAX_TEXT_LEN,
    MAX_KEYS,
    MAX_WINDOWS,
    validateCoord,
    validateButton,
    validateDelta,
    validateText,
    validateKeys,
    validateWindowId,
    validateAppAlias,
    getSession,
  },
}
