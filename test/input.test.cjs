'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const { input, _internal } = require('../src/desktop/input.cjs')

const X11_ENV = { DISPLAY: ':0' }
const WAYLAND_ENV = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' }

function makeRecorder(handler) {
  const calls = []
  const runFile = async (bin, args) => {
    calls.push({ bin, args })
    if (handler) return handler(bin, args)
    return ''
  }
  return { calls, runFile }
}

test('strict validation rejects bad actions, coords, buttons, deltas, text, keys, windowIds, and app aliases', async () => {
  const { runFile } = makeRecorder()
  const deps = { platform: 'linux', env: X11_ENV, runFile }

  await a.rejects(input(null, deps), /Provide an arguments object/)
  await a.rejects(input({ action: 'shell' }, deps), /Unsupported input action/)
  await a.rejects(input({ action: 'move', x: 1.5, y: 10 }, deps), /Invalid x/)
  await a.rejects(input({ action: 'move', x: 10, y: 99999 }, deps), /Invalid y/)
  await a.rejects(input({ action: 'click', button: 'macro' }, deps), /Invalid button/)
  await a.rejects(input({ action: 'scroll', delta: 0 }, deps), /Invalid delta/)
  await a.rejects(input({ action: 'scroll', delta: 100 }, deps), /Invalid delta/)
  await a.rejects(input({ action: 'type', text: '' }, deps), /Invalid text/)
  await a.rejects(input({ action: 'type', text: 'a'.repeat(1025) }, deps), /Invalid text/)
  await a.rejects(input({ action: 'type', text: 'bad\x00char' }, deps), /control characters/)
  await a.rejects(input({ action: 'shortcut', keys: [] }, deps), /Invalid keys/)
  await a.rejects(input({ action: 'shortcut', keys: ['ctrl', '--exec'] }, deps), /Unsupported key/)
  await a.rejects(input({ action: 'shortcut', keys: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, deps), /Invalid keys/)
  await a.rejects(input({ action: 'focus', windowId: '--sync' }, deps), /Invalid windowId/)
  await a.rejects(input({ action: 'close', windowId: '123; rm -rf /' }, deps), /Invalid windowId/)
  await a.rejects(input({ action: 'launch', app: '/bin/sh' }, deps), /Unsupported app alias/)
  await a.rejects(input({ action: 'launch', app: 'bash' }, deps), /Unsupported app alias/)
})

test('platform and display session detection fail safely when unsupported or headless', async () => {
  const { runFile } = makeRecorder()
  await a.rejects(
    input({ action: 'windows' }, { platform: 'win32', env: {}, runFile }),
    /only supported on Linux/
  )
  await a.rejects(
    input({ action: 'windows' }, { platform: 'linux', env: {}, runFile }),
    /No active graphical display session/
  )
  a.equal(_internal.getSession({ platform: 'linux', env: X11_ENV }), 'x11')
  a.equal(_internal.getSession({ platform: 'linux', env: WAYLAND_ENV }), 'wayland')
})

test('X11 backend executes all actions via xdotool with execFile args and safe separators', async () => {
  const { calls, runFile } = makeRecorder((bin, args) => {
    if (bin === 'xdotool' && args[0] === 'search') return '1001\n1002\n'
    if (bin === 'xdotool' && args[0] === 'getwindowname') return args[2] === '1001' ? 'Terminal\n' : 'Docs\n'
    return ''
  })
  const deps = { platform: 'linux', env: X11_ENV, runFile }

  a.deepEqual(await input({ action: 'move', x: 120, y: 340 }, deps), { ok: true, action: 'move', x: 120, y: 340 })
  a.deepEqual(await input({ action: 'click', x: 50, y: 60, button: 'right' }, deps), { ok: true, action: 'click', button: 'right' })
  a.deepEqual(await input({ action: 'scroll', delta: -3 }, deps), { ok: true, action: 'scroll', delta: -3 })
  a.deepEqual(await input({ action: 'drag', x: 10, y: 20, toX: 200, toY: 300 }, deps), {
    ok: true,
    action: 'drag',
    x: 10,
    y: 20,
    toX: 200,
    toY: 300,
    button: 'left',
  })
  // Leading '-' in text must follow '--' separator safely
  a.deepEqual(await input({ action: 'type', text: '--flag hello' }, deps), { ok: true, action: 'type', length: 12 })
  a.deepEqual(await input({ action: 'shortcut', keys: ['Ctrl', 'Shift', 'T'] }, deps), {
    ok: true,
    action: 'shortcut',
    keys: ['ctrl', 'shift', 't'],
  })
  a.deepEqual(await input({ action: 'windows' }, deps), {
    windows: [
      { id: '1001', title: 'Terminal' },
      { id: '1002', title: 'Docs' },
    ],
  })
  a.deepEqual(await input({ action: 'focus', windowId: '1001' }, deps), { ok: true, action: 'focus', windowId: '1001' })
  a.deepEqual(await input({ action: 'close', windowId: '1002' }, deps), { ok: true, action: 'close', windowId: '1002' })

  a.deepEqual(calls[0], { bin: 'xdotool', args: ['mousemove', '--sync', '--', '120', '340'] })
  a.deepEqual(calls[1], { bin: 'xdotool', args: ['mousemove', '--sync', '--', '50', '60'] })
  a.deepEqual(calls[2], { bin: 'xdotool', args: ['click', '--', '3'] })
  a.deepEqual(calls[3], { bin: 'xdotool', args: ['click', '--repeat', '3', '--delay', '20', '--', '4'] })
  a.deepEqual(calls[5], { bin: 'xdotool', args: ['type', '--clearmodifiers', '--delay', '12', '--', '--flag hello'] })
  a.deepEqual(calls[6], { bin: 'xdotool', args: ['key', '--clearmodifiers', '--', 'ctrl+shift+t'] })
})

test('X11 backend fails safely when xdotool is missing or times out', async () => {
  const enoent = Object.assign(Error('spawn xdotool ENOENT'), { code: 'ENOENT' })
  await a.rejects(
    input({ action: 'move', x: 1, y: 1 }, { platform: 'linux', env: X11_ENV, runFile: async () => { throw enoent } }),
    /requires xdotool/
  )

  const timeoutErr = Object.assign(Error('timeout'), { killed: true, signal: 'SIGTERM' })
  await a.rejects(
    input({ action: 'move', x: 1, y: 1 }, { platform: 'linux', env: X11_ENV, runFile: async () => { throw timeoutErr } }),
    /timed out/
  )
})

test('Wayland backend uses wtype, ydotool, hyprctl, and swaymsg with safe failure on missing tools or permissions', async () => {
  const { calls, runFile } = makeRecorder((bin, args) => {
    if (bin === 'hyprctl' && args[0] === 'clients') {
      return JSON.stringify([{ address: '0xabc123', title: 'Browser' }])
    }
    if (bin === 'swaymsg' && args[0] === '-t') {
      return JSON.stringify({
        type: 'root',
        nodes: [{ type: 'con', id: 42, pid: 1000, name: 'Editor', nodes: [] }],
      })
    }
    return ''
  })

  const hyprDeps = {
    platform: 'linux',
    env: { ...WAYLAND_ENV, HYPRLAND_INSTANCE_SIGNATURE: 'sig123' },
    runFile,
  }

  await input({ action: 'move', x: 100, y: 200 }, hyprDeps)
  await input({ action: 'click', button: 'left' }, hyprDeps)
  await input({ action: 'scroll', delta: 2 }, hyprDeps)
  await input({ action: 'type', text: 'hello' }, hyprDeps)
  await input({ action: 'shortcut', keys: ['ctrl', 'c'] }, hyprDeps)
  const hyprWins = await input({ action: 'windows' }, hyprDeps)
  await input({ action: 'focus', windowId: '0xabc123' }, hyprDeps)
  await input({ action: 'close', windowId: '0xabc123' }, hyprDeps)

  a.deepEqual(calls[0], { bin: 'ydotool', args: ['mousemove', '--absolute', '-x', '100', '-y', '200'] })
  a.deepEqual(calls[1], { bin: 'ydotool', args: ['click', '0xC0'] })
  a.deepEqual(calls[2], { bin: 'ydotool', args: ['mousemove', '-w', '--', '0', '-2'] })
  a.deepEqual(calls[3], { bin: 'wtype', args: ['--', 'hello'] })
  a.deepEqual(calls[4], { bin: 'wtype', args: ['-M', 'ctrl', '-k', 'c', '-m', 'ctrl'] })
  a.deepEqual(hyprWins, { windows: [{ id: '0xabc123', title: 'Browser' }] })
  a.deepEqual(calls[6], { bin: 'hyprctl', args: ['dispatch', 'focuswindow', 'address:0xabc123'] })
  a.deepEqual(calls[7], { bin: 'hyprctl', args: ['dispatch', 'closewindow', 'address:0xabc123'] })

  // Sway window listing & focus
  const swayDeps = { platform: 'linux', env: { ...WAYLAND_ENV, SWAYSOCK: '/tmp/sway.sock' }, runFile }
  a.deepEqual(await input({ action: 'windows' }, swayDeps), { windows: [{ id: '42', title: 'Editor' }] })
  await input({ action: 'focus', windowId: '42' }, swayDeps)

  // Generic Wayland without compositor utility -> safe failure
  await a.rejects(
    input({ action: 'windows' }, { platform: 'linux', env: WAYLAND_ENV, runFile }),
    /supported compositor utility/
  )

  // Permission denied on ydotool uinput -> safe failure without bypass
  await a.rejects(
    input(
      { action: 'click' },
      {
        platform: 'linux',
        env: WAYLAND_ENV,
        runFile: async () => {
          throw Object.assign(Error('failed'), { stderr: 'ydotool: failed to open /dev/uinput: Permission denied' })
        },
      }
    ),
    /lacks required system permissions/
  )
})

test('launch only allows fixed app aliases and falls through missing candidates', async () => {
  const attempted = []
  const spawnApp = async bin => {
    attempted.push(bin)
    if (bin === 'firefox') throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
    return { pid: 4321 }
  }

  const res = await input({ action: 'launch', app: 'browser' }, { platform: 'linux', env: X11_ENV, session:async()=>X11_ENV, spawnApp })
  a.deepEqual(res, { ok: true, action: 'launch', app: 'browser', binary: 'chromium' })
  a.deepEqual(attempted, ['firefox', 'chromium'])

  // None installed -> clean error
  await a.rejects(
    input(
      { action: 'launch', app: 'calculator' },
      {
        platform: 'linux',
        env: X11_ENV,
        session:async()=>X11_ENV, spawnApp: async () => {
          throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
        },
      }
    ),
    /No installed application found for alias "calculator"/
  )
})

test('agent input summaries distinguish pointer actions and shortcuts without copying secrets',()=>{
 const {auditInput}=require('../src/desktop/input.cjs')
 const detail=args=>auditInput('input',args)
 a.equal(detail({action:'click',x:0,y:-8,button:'right'}),'Right click at (0, -8)')
 a.equal(detail({action:'click'}),'Left click at current pointer')
 a.equal(detail({action:'drag',x:1,y:2,toX:3,toY:4}),'Left drag from (1, 2) to (3, 4)')
 a.equal(detail({action:'move',x:0,y:20}),'Move to (0, 20)')
 a.equal(detail({action:'scroll',delta:-2}),'Scroll up 2 at current pointer')
 a.equal(detail({action:'shortcut',keys:['super','shift','backspace']}),'Shortcut · Super + Shift + Backspace')
 a.equal(detail({action:'shortcut',keys:['ctrl','c']}),'Shortcut · Ctrl + C')
 a.equal(detail({action:'shortcut',keys:['p','i','n']}),'Shortcut · 3 printable keys hidden')
 a.equal(detail({action:'type',text:'🔑abc'}),'Type · 4 characters hidden')
 a.equal(detail({action:'launch',app:'terminal'}),'Launch terminal')
 for(const args of [{action:'shortcut',keys:['Secret']},{action:'click',button:'Secret'},{action:'type',text:'Secret'},{action:'launch',app:'Secret'}]){
  a.doesNotMatch(detail(args),/Secret/i)
 }
 a.equal(auditInput('browser',{action:'fill',selector:'Secret',value:'Secret'}),'Browser fill · 6 characters hidden')
 a.equal(auditInput('browser',{action:'click',selector:'Secret'}),'Browser click')
 a.equal(auditInput('terminal_input',{input:'Secret'}),'Terminal input · 6 characters hidden')
})

test('pre-aborted signal rejects immediately before invoking any helper or launch', async () => {
  const { calls, runFile } = makeRecorder()
  const ac = new AbortController()
  ac.abort()

  await a.rejects(
    input({ action: 'move', x: 10, y: 20 }, { platform: 'linux', env: X11_ENV, runFile, signal: ac.signal }),
    /aborted/i
  )
  await a.rejects(
    input({ action: 'type', text: 'hi' }, { platform: 'linux', env: WAYLAND_ENV, runFile, signal: ac.signal }),
    /aborted/i
  )
  let spawned = false
  await a.rejects(
    input(
      { action: 'launch', app: 'browser' },
      { platform: 'linux', env: X11_ENV, session:async()=>X11_ENV, spawnApp: async () => { spawned = true }, signal: ac.signal }
    ),
    /aborted/i
  )
  a.equal(calls.length, 0)
  a.equal(spawned, false)
})

test('abort stops multi-step X11, Wayland, and launch actions and forwards signal to helpers', async () => {
  // X11 click with coords: abort during mousemove prevents click step
  const ac1 = new AbortController()
  const x11Calls = []
  await a.rejects(
    input(
      { action: 'click', x: 10, y: 20, button: 'left' },
      {
        platform: 'linux',
        env: X11_ENV,
        signal: ac1.signal,
        runFile: async (bin, args, opts) => {
          x11Calls.push({ bin, args, signal: opts?.signal })
          ac1.abort()
          return ''
        },
      }
    ),
    /aborted/i
  )
  a.equal(x11Calls.length, 1)
  a.equal(x11Calls[0].args[0], 'mousemove')
  a.equal(x11Calls[0].signal, ac1.signal)

  // X11 windows: abort after first getwindowname stops querying remaining windows
  const ac2 = new AbortController()
  const winCalls = []
  await a.rejects(
    input(
      { action: 'windows' },
      {
        platform: 'linux',
        env: X11_ENV,
        signal: ac2.signal,
        runFile: async (bin, args, opts) => {
          winCalls.push({ bin, args, signal: opts?.signal })
          if (args[0] === 'search') return '1001\n1002\n1003\n'
          if (args[0] === 'getwindowname') {
            ac2.abort()
            return 'First\n'
          }
          return ''
        },
      }
    ),
    /aborted/i
  )
  a.equal(winCalls.length, 2)
  a.equal(winCalls[1].args[2], '1001')

  // Wayland scroll with coords: abort during mousemove prevents wheel scroll
  const ac3 = new AbortController()
  const wlCalls = []
  await a.rejects(
    input(
      { action: 'scroll', x: 5, y: 5, delta: 3 },
      {
        platform: 'linux',
        env: WAYLAND_ENV,
        signal: ac3.signal,
        runFile: async (bin, args, opts) => {
          wlCalls.push({ bin, args, signal: opts?.signal })
          ac3.abort()
          return ''
        },
      }
    ),
    /aborted/i
  )
  a.equal(wlCalls.length, 1)
  a.equal(wlCalls[0].args[0], 'mousemove')

  // Launch: abort during first candidate stops trying remaining candidates
  const ac4 = new AbortController()
  const launchAttempts = []
  await a.rejects(
    input(
      { action: 'launch', app: 'browser' },
      {
        platform: 'linux',
        env: X11_ENV,
        signal: ac4.signal,
        session:async()=>X11_ENV, spawnApp: async (bin, opts) => {
          launchAttempts.push({ bin, signal: opts?.signal })
          ac4.abort()
          throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
        },
      }
    ),
    /aborted/i
  )
  a.equal(launchAttempts.length, 1)
  a.equal(launchAttempts[0].signal, ac4.signal)
})

test('aborted drag guarantees best-effort button release on X11 and Wayland without aborted signal', async () => {
  // X11 drag aborted mid-execution must send mouseup without aborted signal
  const acX = new AbortController()
  const xCalls = []
  await a.rejects(
    input(
      { action: 'drag', x: 10, y: 20, toX: 100, toY: 200, button: 'right' },
      {
        platform: 'linux',
        env: X11_ENV,
        signal: acX.signal,
        runFile: async (bin, args, opts) => {
          xCalls.push({ bin, args, signal: opts?.signal })
          if (args[0] === 'mousemove') {
            acX.abort()
            throw Object.assign(Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
          }
          return ''
        },
      }
    ),
    /aborted/i
  )
  a.equal(xCalls.length, 2)
  a.deepEqual(xCalls[1], { bin: 'xdotool', args: ['mouseup', '--', '3'], signal: undefined })

  // Wayland drag aborted during second mousemove must send BUTTON_YDOTOOL_UP without aborted signal
  const acW = new AbortController()
  const wCalls = []
  await a.rejects(
    input(
      { action: 'drag', x: 10, y: 20, toX: 100, toY: 200, button: 'left' },
      {
        platform: 'linux',
        env: WAYLAND_ENV,
        signal: acW.signal,
        runFile: async (bin, args, opts) => {
          wCalls.push({ bin, args, signal: opts?.signal })
          if (args[0] === 'mousemove' && args.includes('100')) {
            acW.abort()
            throw Object.assign(Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
          }
          return ''
        },
      }
    ),
    /aborted/i
  )
  a.equal(wCalls.length, 4)
  a.deepEqual(wCalls[1].args, ['click', '0x40'])
  a.deepEqual(wCalls[3], { bin: 'ydotool', args: ['click', '0x80'], signal: undefined })

  // Even if best-effort release fails, the original abort error still surfaces
  const acW2 = new AbortController()
  await a.rejects(
    input(
      { action: 'drag', x: 1, y: 2, toX: 3, toY: 4, button: 'middle' },
      {
        platform: 'linux',
        env: WAYLAND_ENV,
        signal: acW2.signal,
        runFile: async (_bin, args) => {
          if (args[0] === 'mousemove' && args.includes('3')) {
            acW2.abort()
            throw Object.assign(Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
          }
          if (args[0] === 'click' && args[1] === '0x82') {
            throw Error('release failed')
          }
          return ''
        },
      }
    ),
    /aborted/i
  )
})

test('Hyprland 0.55+ Lua dispatch fallback works for focus and close, normalizes address:, and reports missing windows', async () => {
  const { calls, runFile } = makeRecorder((bin, args) => {
    if (bin === 'hyprctl' && args[0] === 'dispatch' && (args[1] === 'focuswindow' || args[1] === 'closewindow')) {
      throw Object.assign(Error('Command failed'), {
        code: 7,
        stdout: 'error: 3 [string "return hl.dispatch(focuswindow address:...)"]:1: \')\' expected near \'address\'\n\n → Note: dispatch in lua is a shorthand for hl.dispatch(...), your syntax might need to be updated.\n',
        stderr: '',
      })
    }
    if (bin === 'hyprctl' && args[0] === 'dispatch' && String(args[1]).includes('0xdead')) {
      return 'warning: =[C]:-1: hl.focus: window not found\n'
    }
    return 'ok\n'
  })

  const deps = {
    platform: 'linux',
    env: { ...WAYLAND_ENV, HYPRLAND_INSTANCE_SIGNATURE: 'sig-lua' },
    runFile,
  }

  a.deepEqual(await input({ action: 'focus', windowId: '0xabc123' }, deps), { ok: true, action: 'focus', windowId: '0xabc123' })
  a.deepEqual(await input({ action: 'focus', windowId: 'address:0xabc123' }, deps), { ok: true, action: 'focus', windowId: 'address:0xabc123' })
  a.deepEqual(await input({ action: 'close', windowId: '0xabc123' }, deps), { ok: true, action: 'close', windowId: '0xabc123' })
  await a.rejects(input({ action: 'focus', windowId: '0xdead' }, deps), /not found/i)

  a.deepEqual(calls[0], { bin: 'hyprctl', args: ['dispatch', 'focuswindow', 'address:0xabc123'] })
  a.deepEqual(calls[1], { bin: 'hyprctl', args: ['dispatch', 'hl.dsp.focus({ window = "address:0xabc123" })'] })
  a.deepEqual(calls[2], { bin: 'hyprctl', args: ['dispatch', 'focuswindow', 'address:0xabc123'] })
  a.deepEqual(calls[3], { bin: 'hyprctl', args: ['dispatch', 'hl.dsp.focus({ window = "address:0xabc123" })'] })
  a.deepEqual(calls[4], { bin: 'hyprctl', args: ['dispatch', 'closewindow', 'address:0xabc123'] })
  a.deepEqual(calls[5], { bin: 'hyprctl', args: ['dispatch', 'hl.dsp.window.close({ window = "address:0xabc123" })'] })
})

test('captureActiveWindow and restoreActiveWindow support Hyprland, Sway, and X11 while skipping own PID', async () => {
  const { captureActiveWindow, restoreActiveWindow } = require('../src/desktop/input.cjs')

  // Hyprland Lua capture + restore
  const hyprCalls = []
  const hyprRun = async (bin, args) => {
    hyprCalls.push({ bin, args })
    if (args[0] === 'activewindow') return JSON.stringify({ address: '0x55fa1234', pid: 4242, class: 'firefox' })
    if (args[0] === 'dispatch' && args[1] === 'focuswindow') {
      throw Object.assign(Error('failed'), { stdout: 'Note: dispatch in lua is a shorthand for hl.dispatch(...)' })
    }
    return 'ok\n'
  }
  const hyprDeps = { platform: 'linux', env: { ...WAYLAND_ENV, HYPRLAND_INSTANCE_SIGNATURE: 'sig' }, ownPid: 9999, runFile: hyprRun }
  const hToken = await captureActiveWindow(hyprDeps)
  a.deepEqual(hToken, { backend: 'hyprland', id: '0x55fa1234' })
  a.equal(await restoreActiveWindow(hToken, hyprDeps), true)
  a.deepEqual(hyprCalls.at(-1), { bin: 'hyprctl', args: ['dispatch', 'hl.dsp.focus({ window = "address:0x55fa1234" })'] })

  // Hyprland skips PC Use's own window
  a.equal(await captureActiveWindow({ ...hyprDeps, ownPid: 4242 }), null)

  // Sway capture + restore
  const swayCalls = []
  const swayDeps = {
    platform: 'linux',
    env: { ...WAYLAND_ENV, SWAYSOCK: '/tmp/sway.sock' },
    ownPid: 9999,
    runFile: async (bin, args) => {
      swayCalls.push({ bin, args })
      if (args[0] === '-t') {
        return JSON.stringify({
          type: 'root',
          nodes: [{ type: 'con', id: 77, pid: 5000, app_id: 'firefox', focused: true, nodes: [] }],
        })
      }
      return ''
    },
  }
  const sToken = await captureActiveWindow(swayDeps)
  a.deepEqual(sToken, { backend: 'sway', id: '77' })
  a.equal(await restoreActiveWindow(sToken, swayDeps), true)
  a.deepEqual(swayCalls.at(-1), { bin: 'swaymsg', args: ['[con_id=77]', 'focus'] })

  // X11 capture + restore
  const xCalls = []
  const xDeps = {
    platform: 'linux',
    env: X11_ENV,
    ownPid: 9999,
    runFile: async (bin, args) => {
      xCalls.push({ bin, args })
      if (args[0] === 'getactivewindow') return '123456\n'
      if (args[0] === 'getwindowpid') return '5000\n'
      return ''
    },
  }
  const xToken = await captureActiveWindow(xDeps)
  a.deepEqual(xToken, { backend: 'x11', id: '123456' })
  a.equal(await restoreActiveWindow(xToken, xDeps), true)
  a.deepEqual(xCalls.at(-1), { bin: 'xdotool', args: ['windowactivate', '--sync', '--', '123456'] })

  // X11 skips own PID
  a.equal(await captureActiveWindow({ ...xDeps, ownPid: 5000 }), null)

  // Windows capture + restore (PowerShell Win32 HWND)
  const winCalls = []
  const winDeps = {
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    ownPid: 9999,
    runFile: async (bin, args) => {
      winCalls.push({ bin, args })
      if (args.at(-1).includes('GetForegroundWindow')) return '131584:4242\r\n'
      return 'ok\r\n'
    },
  }
  const wToken = await captureActiveWindow(winDeps)
  a.deepEqual(wToken, { backend: 'win32', id: '131584' })
  a.equal(await restoreActiveWindow(wToken, winDeps), true)
  a.match(winCalls[0].bin, /powershell\.exe$/i)
  a.match(winCalls[1].args.at(-1), /SetForegroundWindow/)
  a.equal(await captureActiveWindow({ ...winDeps, ownPid: 4242 }), null)
  a.equal(await restoreActiveWindow({ backend: 'win32', id: '123; calc' }, winDeps), false)

  // macOS capture + restore (NSWorkspace / NSRunningApplication via osascript JXA)
  const macCalls = []
  const macDeps = {
    platform: 'darwin',
    env: {},
    ownPid: 9999,
    runFile: async (bin, args) => {
      macCalls.push({ bin, args })
      if (args.at(-1).includes('frontmostApplication')) return '7777\n'
      return 'ok\n'
    },
  }
  const mToken = await captureActiveWindow(macDeps)
  a.deepEqual(mToken, { backend: 'darwin', id: '7777' })
  a.equal(await restoreActiveWindow(mToken, macDeps), true)
  a.equal(macCalls[0].bin, '/usr/bin/osascript')
  a.match(macCalls[1].args.at(-1), /runningApplicationWithProcessIdentifier\(7777\)/)
  a.equal(await captureActiveWindow({ ...macDeps, ownPid: 7777 }), null)
  a.equal(await restoreActiveWindow({ backend: 'darwin', id: '7777); bad(' }, macDeps), false)
})
