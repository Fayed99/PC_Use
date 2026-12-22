'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const { desktop, _internal } = require('../src/desktop/desktop.cjs')

const SAMPLE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

function makeMockImage(buf = SAMPLE_PNG, { empty = false, width = 1920, height = 1080, onResize } = {}) {
  return {
    isEmpty: () => empty,
    toPNG: () => buf,
    getSize: () => ({ width, height }),
    resize: opts => {
      if (onResize) return onResize(opts)
      return makeMockImage(SAMPLE_PNG, { width: opts.width, height })
    },
  }
}

function makeMockElectron(overrides = {}) {
  let clipText = 'hello world'
  const displays = overrides.displays || [
    {
      id: 10,
      label: 'Built-in Retina Display',
      bounds: { x: 0, y: 0, width: 2560, height: 1440 },
      scaleFactor: 2,
    },
    {
      id: 20,
      label: 'External Monitor',
      bounds: { x: 2560, y: 0, width: 1920, height: 1080 },
      scaleFactor: 1,
    },
  ]

  return {
    screen: {
      getAllDisplays: () => displays,
      getPrimaryDisplay: () => displays[0],
      ...(overrides.screen || {}),
    },
    desktopCapturer: {
      getSources: async opts => {
        if (overrides.onGetSources) overrides.onGetSources(opts)
        return (
          overrides.sources || [
            { id: 'screen:10:0', display_id: '10', name: 'Screen 1', thumbnail: makeMockImage(SAMPLE_PNG) },
            {
              id: 'screen:20:0',
              display_id: '20',
              name: 'Screen 2',
              thumbnail: makeMockImage(Buffer.concat([SAMPLE_PNG, Buffer.from([5, 6])])),
            },
          ]
        )
      },
      ...(overrides.desktopCapturer || {}),
    },
    clipboard: {
      readText: () => clipText,
      writeText: t => {
        clipText = t
      },
      ...(overrides.clipboard || {}),
    },
    systemPreferences: {
      getMediaAccessStatus: () => 'granted',
      ...(overrides.systemPreferences || {}),
    },
  }
}

test('rejects unsupported actions, input injection attempts, and missing Electron runtime', async () => {
  const electron = makeMockElectron()
  for (const bad of [undefined, '', 'click', 'type', 'mouse_move', 'keypress', 'exec']) {
    await a.rejects(desktop({ action: bad }, { electron }), /Unsupported desktop action/)
  }
  await a.rejects(desktop(null, { electron }), /Provide an arguments object/)
  // Outside Electron (no mock passed), require('electron') returns a string path, not main API.
  await a.rejects(desktop({ action: 'monitors' }), /Electron main process/)
})

test('monitors lists displays with normalized metadata and primary flag', async () => {
  const electron = makeMockElectron()
  const res = await desktop({ action: 'monitors' }, { electron })
  a.deepEqual(res, {
    monitors: [
      {
        id: '10',
        label: 'Built-in Retina Display',
        primary: true,
        bounds: { x: 0, y: 0, width: 2560, height: 1440 },
        scaleFactor: 2,
      },
      {
        id: '20',
        label: 'External Monitor',
        primary: false,
        bounds: { x: 2560, y: 0, width: 1920, height: 1080 },
        scaleFactor: 1,
      },
    ],
  })
})

test('screenshot captures primary or requested display with bounded dimensions and exact return shape', async () => {
  let seenOpts = null
  const electron = makeMockElectron({
    onGetSources: opts => {
      seenOpts = opts
    },
  })

  // Primary display (2560x1440 @ 2x -> 5120x2880 -> bounded to 1920x1080)
  const primaryShot = await desktop({ action: 'screenshot' }, { electron, platform: 'linux', env: {} })
  a.deepEqual(Object.keys(primaryShot).sort(), ['base64', 'mimeType', 'size'])
  a.equal(primaryShot.mimeType, 'image/png')
  a.equal(primaryShot.size, SAMPLE_PNG.length)
  a.equal(primaryShot.base64, SAMPLE_PNG.toString('base64'))
  a.deepEqual(seenOpts.types, ['screen'])
  a.deepEqual(seenOpts.thumbnailSize, { width: 1920, height: 1080 })

  // Specific displayId
  const secondShot = await desktop({ action: 'screenshot', displayId: '20' }, { electron, platform: 'linux', env: {} })
  a.equal(secondShot.mimeType, 'image/png')
  a.equal(secondShot.size, SAMPLE_PNG.length + 2)

  // Unknown displayId
  await a.rejects(
    desktop({ action: 'screenshot', displayId: '999' }, { electron, platform: 'linux', env: {} }),
    /Display not found: 999/
  )
})

test('screenshot enforces max image byte cap with resize fallback', async () => {
  const huge = Buffer.alloc(2048, 0xaa)
  const small = Buffer.alloc(128, 0xbb)
  let resizedTo = null

  const electronResized = makeMockElectron({
    sources: [
      {
        id: 'screen:10:0',
        display_id: '10',
        thumbnail: makeMockImage(huge, {
          width: 1920,
          height: 1080,
          onResize: opts => {
            resizedTo = opts.width
            return makeMockImage(small, { width: opts.width, height: 540 })
          },
        }),
      },
    ],
  })

  const res = await desktop(
    { action: 'screenshot' },
    { electron: electronResized, platform: 'linux', env: {}, maxImageBytes: 512 }
  )
  a.ok(resizedTo > 0 && resizedTo < 1920)
  a.equal(res.size, small.length)
  a.equal(res.mimeType, 'image/png')

  // If still oversized after resize, reject clearly
  const electronStillHuge = makeMockElectron({
    sources: [
      {
        id: 'screen:10:0',
        display_id: '10',
        thumbnail: makeMockImage(huge, {
          onResize: () => makeMockImage(huge),
        }),
      },
    ],
  })
  await a.rejects(
    desktop({ action: 'screenshot' }, { electron: electronStillHuge, platform: 'linux', env: {}, maxImageBytes: 512 }),
    /exceeds maximum allowed size/
  )
})

test('respects macOS screen recording permission and Wayland portal behavior', async () => {
  // macOS denied -> fails before invoking desktopCapturer
  let called = false
  const macDenied = makeMockElectron({
    systemPreferences: { getMediaAccessStatus: () => 'denied' },
    onGetSources: () => {
      called = true
    },
  })
  await a.rejects(
    desktop({ action: 'screenshot' }, { electron: macDenied, platform: 'darwin' }),
    /Screen recording permission denied/
  )
  a.equal(called, false)

  // Wayland portal cancelled (empty sources)
  const waylandCancelled = makeMockElectron({ sources: [] })
  await a.rejects(
    desktop(
      { action: 'screenshot' },
      { electron: waylandCancelled, platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' } }
    ),
    /Wayland portal/
  )

  // Wayland portal returns single screen without display_id
  const waylandOk = makeMockElectron({
    sources: [{ id: 'screen:0:0', display_id: '', name: 'Portal Screen', thumbnail: makeMockImage(SAMPLE_PNG) }],
  })
  const shot = await desktop(
    { action: 'screenshot', displayId: '10' },
    { electron: waylandOk, platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }
  )
  a.equal(shot.size, SAMPLE_PNG.length)
  a.equal(shot.mimeType, 'image/png')

  // Wayland portal timeout
  const waylandHung = makeMockElectron({
    desktopCapturer: {
      getSources: () => new Promise(() => {}),
    },
  })
  await a.rejects(
    desktop(
      { action: 'screenshot' },
      { electron: waylandHung, platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' }, captureTimeoutMs: 25 }
    ),
    /timed out.*Wayland portal/i
  )
})

test('clipboard_read and clipboard_write enforce bounds and UTF-8 safety', async () => {
  const electron = makeMockElectron()

  const r1 = await desktop({ action: 'clipboard_read' }, { electron })
  a.deepEqual(r1, { text: 'hello world', size: 11, truncated: false })

  const w1 = await desktop({ action: 'clipboard_write', text: 'new text ✓' }, { electron })
  a.deepEqual(w1, { written: true, size: Buffer.byteLength('new text ✓', 'utf8') })

  const r2 = await desktop({ action: 'clipboard_read' }, { electron })
  a.equal(r2.text, 'new text ✓')

  // UTF-8 safe truncation on read (each emoji is 4 bytes; cap at 6 bytes -> 1 emoji = 4 bytes)
  await desktop({ action: 'clipboard_write', text: '🌳🌳🌳' }, { electron })
  const rTrunc = await desktop({ action: 'clipboard_read' }, { electron, maxClipboardBytes: 6 })
  a.deepEqual(rTrunc, { text: '🌳', size: 4, truncated: true })

  // Oversized write rejected
  await a.rejects(
    desktop({ action: 'clipboard_write', text: 'x'.repeat(20) }, { electron, maxClipboardBytes: 10 }),
    /exceeds maximum allowed size/
  )

  // Non-string write rejected
  await a.rejects(desktop({ action: 'clipboard_write', text: 123 }, { electron }), /Provide text as a string/)
})

test('ocr captures screen, runs local tesseract, bounds text, and handles missing binary', async () => {
  const electron = makeMockElectron()
  let receivedPng = null

  const res = await desktop(
    { action: 'ocr', displayId: '10' },
    {
      electron,
      platform: 'linux',
      env: {},
      runTesseract: async png => {
        receivedPng = png
        return '  Detected Invoice #42  \n'
      },
    }
  )
  a.ok(Buffer.isBuffer(receivedPng))
  a.deepEqual(receivedPng, SAMPLE_PNG)
  a.deepEqual(res, { text: 'Detected Invoice #42', truncated: false, engine: 'tesseract' })

  // Bounded OCR output
  const bounded = await desktop(
    { action: 'ocr' },
    {
      electron,
      platform: 'linux',
      env: {},
      maxOcrBytes: 8,
      runTesseract: async () => '0123456789abcdef',
    }
  )
  a.deepEqual(bounded, { text: '01234567', truncated: true, engine: 'tesseract' })

  // Missing tesseract binary reports clean unavailable error
  await a.rejects(
    _internal.runTesseract(SAMPLE_PNG, { tesseractPath: '/nonexistent/tesseract-missing-bin' }),
    /tesseract is not installed/
  )
})

test('persistent Wayland PipeWire capture reuses one portal session across screenshots and OCR, handles concurrent requests, and releases on revocation/pause', async t => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const { ScreenCaptureSessions } = require('../src/desktop/capture-session.cjs')
  const { Control } = require('../src/core/control.cjs')

  // Verify capture.html exists with strict CSP
  const captureHtml = fs.readFileSync(path.join(__dirname, '../ui/capture.html'), 'utf8')
  a.match(captureHtml, /Content-Security-Policy/i)
  a.match(captureHtml, /__pcUseStartCapture/)
  a.match(captureHtml, /__pcUseGrabFrame/)
  a.match(captureHtml, /__pcUseStopCapture/)

  let created = 0
  let closed = 0
  let frameCount = 0
  const endedCallbacks = []
  let onChangeCalls = 0
  const manager = new ScreenCaptureSessions({
    onChange: () => { onChangeCalls += 1 },
    createSession: async ({ onEnded }) => {
      created += 1
      endedCallbacks.push(onEnded)
      let isClosed = false
      await new Promise(r => setTimeout(r, 15))
      return {
        grabFrame: async () => {
          if (isClosed) return { ended: true }
          frameCount += 1
          return { png: Buffer.concat([SAMPLE_PNG, Buffer.from([frameCount])]) }
        },
        close: () => {
          if (!isClosed) {
            isClosed = true
            closed += 1
          }
        },
      }
    },
  })

  const waylandElectron = {
    ...makeMockElectron(),
    BrowserWindow: function FakeBrowserWindow() {},
    session: { fromPartition: () => ({}) },
  }
  const deps = {
    electron: waylandElectron,
    platform: 'linux',
    env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1' },
    captureSession: manager,
    captureScope: { id: 'conn-a', channel: 'ch-1', client: 'Assistant A' },
  }

  // Concurrent requests for the same connection share ONE portal authorization
  const [s1, s2] = await Promise.all([
    desktop({ action: 'screenshot' }, deps),
    desktop({ action: 'screenshot' }, deps),
  ])
  a.equal(created, 1, 'concurrent screenshots must open only one portal session')
  a.equal(s1.mimeType, 'image/png')
  a.equal(s2.mimeType, 'image/png')
  a.equal(manager.list().length, 1)
  a.equal(manager.list()[0].client, 'Assistant A')
  a.ok(onChangeCalls >= 1)

  // Subsequent screenshots and OCR reuse the existing PipeWire session with zero new prompts
  const s3 = await desktop({ action: 'screenshot' }, deps)
  const ocr = await desktop({ action: 'ocr' }, { ...deps, runTesseract: async () => 'Reused OCR' })
  a.equal(created, 1)
  a.equal(s3.mimeType, 'image/png')
  a.equal(ocr.text, 'Reused OCR')
  a.equal(frameCount, 4)

  // Different connection gets its own isolated session
  const depsB = { ...deps, captureScope: { id: 'conn-b', channel: 'ch-2', client: 'Assistant B' } }
  await desktop({ action: 'screenshot' }, depsB)
  a.equal(created, 2)
  a.equal(manager.list().length, 2)

  // Revoking conn-a releases ONLY conn-a's session
  manager.clear(entry => entry.id === 'conn-a')
  a.equal(closed, 1)
  a.equal(manager.list().length, 1)
  a.equal(manager.list()[0].id, 'conn-b')

  // OS/compositor ending stream cleans up session so next authorized capture cleanly re-prompts
  endedCallbacks[1]()
  a.equal(closed, 2)
  a.equal(manager.list().length, 0)
  await desktop({ action: 'screenshot' }, depsB)
  a.equal(created, 3)

  // Control.pause(true) and Control.revoke(id) release persistent screen capture sessions
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cap-ctrl-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const c = new Control()
  c.screenCapture = manager
  const w = await c.add(dir, 'CapWs')
  const saved = await c.save({ name: 'CapBot', confirmAutomatic: true, rules: { [w.id]: { desktop: 'allow' } } })
  c.pause(false)
  await desktop({ action: 'screenshot' }, { ...deps, captureScope: { id: saved.id, channel: 'local', client: saved.name } })
  a.equal(manager.list().some(s => s.id === saved.id), true)
  c.pause(true)
  a.equal(manager.list().length, 0, 'pause(true) must release all capture sessions')
  c.pause(false)
  await desktop({ action: 'screenshot' }, { ...deps, captureScope: { id: saved.id, channel: 'local', client: saved.name } })
  a.equal(manager.list().length, 1)
  c.revoke(saved.id)
  a.equal(manager.list().length, 0, 'revoke(id) must release the connection capture session')
})
