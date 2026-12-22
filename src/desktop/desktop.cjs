'use strict'

const { execFile } = require('node:child_process')

const ACTIONS = new Set(['monitors', 'screenshot', 'clipboard_read', 'clipboard_write', 'ocr'])
const MAX_CAPTURE_DIM = 1920
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_CLIPBOARD_BYTES = 256 * 1024
const MAX_OCR_BYTES = 128 * 1024
const CAPTURE_TIMEOUT_MS = 15_000
const OCR_TIMEOUT_MS = 15_000
const OCR_MAX_BUFFER = 512 * 1024

function getElectron(deps = {}) {
  if (deps.electron) return deps.electron
  try {
    const mod = require('electron')
    if (mod && typeof mod === 'object') return mod
  } catch {
    // Not running inside Electron main process.
  }
  return null
}

function isWayland(deps = {}) {
  const platform = deps.platform || process.platform
  const env = deps.env || process.env
  return platform === 'linux' && (env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY))
}

function truncateUtf8(str, maxBytes) {
  const buf = Buffer.from(str, 'utf8')
  if (buf.length <= maxBytes) {
    return { text: str, size: buf.length, truncated: false }
  }
  // Avoid splitting a multi-byte UTF-8 sequence.
  let end = maxBytes
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1
  }
  const sliced = buf.subarray(0, end)
  return { text: sliced.toString('utf8'), size: sliced.length, truncated: true }
}

function boundedThumbnailSize(display) {
  const rawW = Number(display?.bounds?.width) || 1920
  const rawH = Number(display?.bounds?.height) || 1080
  const scale = Number(display?.scaleFactor) > 0 ? Number(display.scaleFactor) : 1
  const physW = Math.max(1, Math.round(rawW * scale))
  const physH = Math.max(1, Math.round(rawH * scale))
  const longest = Math.max(physW, physH)
  if (longest <= MAX_CAPTURE_DIM) {
    return { width: physW, height: physH }
  }
  const ratio = MAX_CAPTURE_DIM / longest
  return {
    width: Math.max(1, Math.round(physW * ratio)),
    height: Math.max(1, Math.round(physH * ratio)),
  }
}

function permissionDeniedError(deps = {}) {
  const platform = deps.platform || process.platform
  if (platform === 'darwin') {
    return Error('Screen recording permission denied. Enable Screen Recording in System Settings > Privacy & Security.')
  }
  if (isWayland(deps)) {
    return Error('Screen capture was denied or cancelled in the Wayland portal.')
  }
  return Error('Screen capture failed or was denied by the operating system.')
}

function checkScreenPermission(electron, deps = {}) {
  const platform = deps.platform || process.platform
  const prefs = electron && electron.systemPreferences
  if (platform === 'darwin' && prefs && typeof prefs.getMediaAccessStatus === 'function') {
    const status = prefs.getMediaAccessStatus('screen')
    if (status === 'denied' || status === 'restricted') {
      throw permissionDeniedError(deps)
    }
  }
}

function withTimeout(promise, ms, message) {
  let timer
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(message)), ms)
  })
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer))
}

function listMonitors(electron) {
  const scr = electron && electron.screen
  if (!scr || typeof scr.getAllDisplays !== 'function') {
    throw Error('Electron screen API unavailable. Run inside the Electron main process.')
  }
  const displays = scr.getAllDisplays() || []
  const primary = typeof scr.getPrimaryDisplay === 'function' ? scr.getPrimaryDisplay() : null
  const primaryId = primary ? String(primary.id) : null

  return {
    monitors: displays.map(d => ({
      id: String(d.id),
      label: typeof d.label === 'string' && d.label.trim() ? d.label.trim() : `Display ${d.id}`,
      primary: primaryId !== null ? String(d.id) === primaryId : false,
      bounds: {
        x: Number(d.bounds?.x) || 0,
        y: Number(d.bounds?.y) || 0,
        width: Number(d.bounds?.width) || 0,
        height: Number(d.bounds?.height) || 0,
      },
      scaleFactor: Number(d.scaleFactor) > 0 ? Number(d.scaleFactor) : 1,
    })),
  }
}

async function captureScreenPng(electron, displayId, deps = {}) {
  if (isWayland(deps) && deps.captureSession && deps.captureSession.isSupported(electron)) {
    return deps.captureSession.capture(electron, deps.captureScope || {}, {
      maxDim: MAX_CAPTURE_DIM,
      maxBytes: deps.maxImageBytes ?? MAX_IMAGE_BYTES,
      signal: deps.signal,
      startTimeoutMs: deps.captureTimeoutMs,
    })
  }

  const capturer = electron && electron.desktopCapturer
  const scr = electron && electron.screen
  if (!capturer || typeof capturer.getSources !== 'function') {
    throw Error('Electron desktopCapturer API unavailable. Run inside the Electron main process.')
  }

  checkScreenPermission(electron, deps)

  const displays = scr && typeof scr.getAllDisplays === 'function' ? scr.getAllDisplays() || [] : []
  const primary = scr && typeof scr.getPrimaryDisplay === 'function' ? scr.getPrimaryDisplay() : null
  const requestedId = displayId !== undefined && displayId !== null && String(displayId).trim() !== ''
    ? String(displayId).trim()
    : null

  let targetDisplay = primary || displays[0] || null
  if (requestedId && displays.length > 0) {
    const matchedDisplay = displays.find(d => String(d.id) === requestedId)
    if (matchedDisplay) targetDisplay = matchedDisplay
  }

  const thumbnailSize = boundedThumbnailSize(targetDisplay)
  const timeoutMs = deps.captureTimeoutMs ?? CAPTURE_TIMEOUT_MS

  let sources
  try {
    sources = await withTimeout(
      capturer.getSources({ types: ['screen'], thumbnailSize, fetchWindowIcons: false }),
      timeoutMs,
      isWayland(deps)
        ? 'Screen capture timed out waiting for the Wayland portal.'
        : 'Screen capture timed out.'
    )
  } catch (err) {
    const msg = String(err && err.message ? err.message : err)
    if (/timed out/i.test(msg)) throw err
    throw permissionDeniedError(deps)
  }

  if (!Array.isArray(sources) || sources.length === 0) {
    throw permissionDeniedError(deps)
  }

  let source = null
  if (requestedId) {
    source = sources.find(s => String(s.display_id) === requestedId || String(s.id) === requestedId) || null
    // On Wayland, the portal returns the single screen chosen by the user and may omit display_id.
    if (!source && isWayland(deps) && sources.length === 1 && !sources[0].display_id) {
      const displayKnown = displays.length === 0 || displays.some(d => String(d.id) === requestedId)
      if (displayKnown) source = sources[0]
    }
    if (!source) {
      throw Error(`Display not found: ${requestedId}`)
    }
  } else {
    const primaryId = primary ? String(primary.id) : null
    source = (primaryId && sources.find(s => String(s.display_id) === primaryId)) || sources[0]
  }

  let image = source && source.thumbnail
  if (!image || (typeof image.isEmpty === 'function' && image.isEmpty())) {
    throw permissionDeniedError(deps)
  }

  let png = image.toPNG()
  if (!Buffer.isBuffer(png) || png.length === 0) {
    throw permissionDeniedError(deps)
  }

  const maxBytes = deps.maxImageBytes ?? MAX_IMAGE_BYTES
  if (png.length > maxBytes && typeof image.resize === 'function' && typeof image.getSize === 'function') {
    const cur = image.getSize()
    if (cur && cur.width > 1) {
      const scale = Math.sqrt(maxBytes / png.length) * 0.9
      const nextWidth = Math.max(1, Math.floor(cur.width * Math.min(0.75, scale)))
      image = image.resize({ width: nextWidth })
      png = image.toPNG()
    }
  }

  if (png.length > maxBytes) {
    throw Error(`Screenshot exceeds maximum allowed size (${maxBytes} bytes).`)
  }

  return png
}

function readClipboard(electron, deps = {}) {
  const cb = electron && electron.clipboard
  if (!cb || typeof cb.readText !== 'function') {
    throw Error('Electron clipboard API unavailable. Run inside the Electron main process.')
  }
  const raw = cb.readText()
  const str = typeof raw === 'string' ? raw : ''
  return truncateUtf8(str, deps.maxClipboardBytes ?? MAX_CLIPBOARD_BYTES)
}

function writeClipboard(electron, text, deps = {}) {
  const cb = electron && electron.clipboard
  if (!cb || typeof cb.writeText !== 'function') {
    throw Error('Electron clipboard API unavailable. Run inside the Electron main process.')
  }
  if (typeof text !== 'string') {
    throw Error('Provide text as a string for clipboard_write.')
  }
  const maxBytes = deps.maxClipboardBytes ?? MAX_CLIPBOARD_BYTES
  const size = Buffer.byteLength(text, 'utf8')
  if (size > maxBytes) {
    throw Error(`Clipboard text exceeds maximum allowed size (${maxBytes} bytes).`)
  }
  cb.writeText(text)
  return { written: true, size }
}

function runTesseract(pngBuffer, deps = {}) {
  if (typeof deps.runTesseract === 'function') {
    return deps.runTesseract(pngBuffer)
  }
  const bin = deps.tesseractPath || 'tesseract'
  const timeout = deps.ocrTimeoutMs ?? OCR_TIMEOUT_MS
  const maxBuffer = deps.ocrMaxBuffer ?? OCR_MAX_BUFFER

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (err, out) => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve(out)
    }

    let child
    try {
      child = execFile(
        bin,
        ['stdin', 'stdout'],
        { timeout, maxBuffer, windowsHide: true, encoding: 'utf8' },
        (err, stdout) => {
          if (err) {
            if (err.code === 'ENOENT') {
              return finish(Error('Local OCR unavailable: tesseract is not installed.'))
            }
            if (err.killed || err.signal === 'SIGTERM' || err.code === 'ETIMEDOUT') {
              return finish(Error('Local OCR timed out.'))
            }
            return finish(Error('Local OCR failed.'))
          }
          finish(null, typeof stdout === 'string' ? stdout : '')
        }
      )
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return finish(Error('Local OCR unavailable: tesseract is not installed.'))
      }
      return finish(Error('Local OCR failed to start.'))
    }

    if (child && child.stdin) {
      child.stdin.on('error', () => {})
      child.stdin.end(pngBuffer)
    }
  })
}

async function runOcr(electron, displayId, deps = {}) {
  const png = await captureScreenPng(electron, displayId, deps)
  const rawText = await runTesseract(png, deps)
  const cleaned = typeof rawText === 'string' ? rawText.trim() : ''
  const bounded = truncateUtf8(cleaned, deps.maxOcrBytes ?? MAX_OCR_BYTES)
  return {
    text: bounded.text,
    truncated: bounded.truncated,
    engine: 'tesseract',
  }
}

async function desktop(args = {}, deps = {}) {
  if (!args || typeof args !== 'object') {
    throw Error('Provide an arguments object with an action.')
  }
  const { action, displayId, text } = args
  if (typeof action !== 'string' || !ACTIONS.has(action)) {
    throw Error(`Unsupported desktop action: ${String(action)}`)
  }

  const electron = getElectron(deps)
  if (!electron) {
    throw Error('Desktop features require the Electron main process.')
  }

  switch (action) {
    case 'monitors':
      return listMonitors(electron)
    case 'screenshot': {
      const png = await captureScreenPng(electron, displayId, deps)
      return {
        base64: png.toString('base64'),
        mimeType: 'image/png',
        size: png.length,
      }
    }
    case 'clipboard_read':
      return readClipboard(electron, deps)
    case 'clipboard_write':
      return writeClipboard(electron, text, deps)
    case 'ocr':
      return runOcr(electron, displayId, deps)
    default:
      throw Error(`Unsupported desktop action: ${String(action)}`)
  }
}

module.exports = {
  desktop,
  _internal: {
    ACTIONS,
    MAX_CAPTURE_DIM,
    MAX_IMAGE_BYTES,
    MAX_CLIPBOARD_BYTES,
    MAX_OCR_BYTES,
    truncateUtf8,
    boundedThumbnailSize,
    isWayland,
    runTesseract,
  },
}
