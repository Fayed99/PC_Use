'use strict'

const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { pathToFileURL } = require('node:url')

const CAPTURE_PAGE = path.resolve(__dirname, '../../ui/capture.html')
const START_TIMEOUT_MS = 60_000
const FRAME_TIMEOUT_MS = 10_000
const MAX_SESSIONS = 8

function withTimeoutAndAbort(promise, ms, timeoutMessage, signal) {
  let timer
  let onAbort
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(Object.assign(Error('Screen capture cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' }))
    }
    const finish = (err, val) => {
      clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve(val)
    }
    timer = setTimeout(() => finish(Error(timeoutMessage)), ms)
    if (signal) {
      onAbort = () => finish(Object.assign(Error('Screen capture cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' }))
      signal.addEventListener('abort', onAbort, { once: true })
    }
    Promise.resolve(promise).then(val => finish(null, val), err => finish(err))
  })
}

async function createElectronPipeWireSession({ electron, signal, timeoutMs = START_TIMEOUT_MS, onEnded } = {}) {
  const BrowserWindow = electron?.BrowserWindow
  const sessionApi = electron?.session
  if (typeof BrowserWindow !== 'function' || typeof sessionApi?.fromPartition !== 'function') {
    throw Error('Electron BrowserWindow and session APIs are unavailable.')
  }

  const partition = 'pc-use-capture-' + randomUUID()
  const ses = sessionApi.fromPartition(partition)
  const allowedUrl = pathToFileURL(CAPTURE_PAGE).href
  let closed = false
  let armed = true
  let win = null

  const close = () => {
    if (closed) return
    closed = true
    armed = false
    try {
      if (win && !win.isDestroyed()) {
        void win.webContents?.executeJavaScript?.('window.__pcUseStopCapture?.()').catch(() => {})
      }
    } catch {}
    try { ses.setDisplayMediaRequestHandler?.(null) } catch {}
    try { ses.webRequest?.onBeforeRequest?.(null) } catch {}
    try {
      if (win && !win.isDestroyed()) win.destroy()
    } catch {}
    win = null
  }

  try {
    ses.webRequest?.onBeforeRequest?.((details, cb) => {
      cb({ cancel: details.url !== allowedUrl })
    })
    ses.setPermissionCheckHandler?.((_wc, perm) => perm === 'display-capture' || perm === 'media')
    ses.setPermissionRequestHandler?.((_wc, perm, cb) => cb(perm === 'display-capture' || perm === 'media'))
    // On Wayland/PipeWire, pass a screen placeholder directly so Chromium delegates
    // once to xdg-desktop-portal without a redundant desktopCapturer.getSources() prompt.
    ses.setDisplayMediaRequestHandler?.((_req, cb) => {
      if (!armed || closed) return cb({})
      armed = false
      cb({ video: { id: 'screen:0:0', name: 'Screen' } })
    })

    win = new BrowserWindow({
      width: 320,
      height: 180,
      show: false,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    })

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', e => e.preventDefault())
    win.webContents.on('render-process-gone', () => {
      close()
      onEnded?.()
    })
    win.on('closed', () => {
      closed = true
      onEnded?.()
    })

    await withTimeoutAndAbort(
      win.loadFile(CAPTURE_PAGE),
      10_000,
      'Screen capture helper failed to load.',
      signal
    )

    try {
      await withTimeoutAndAbort(
        win.webContents.executeJavaScript('window.__pcUseStartCapture()', true),
        timeoutMs,
        'Screen capture timed out waiting for the Wayland portal.',
        signal
      )
    } catch (err) {
      close()
      const msg = String(err?.message || err)
      if (/timed out/i.test(msg) || err?.name === 'AbortError' || err?.code === 'ABORT_ERR') throw err
      throw Error('Screen capture was denied or cancelled in the Wayland portal.')
    }

    return {
      async grabFrame({ maxDim, maxBytes, timeoutMs: frameTimeout = FRAME_TIMEOUT_MS, signal: grabSignal } = {}) {
        if (closed || !win || win.isDestroyed()) return { ended: true }
        const dim = Math.max(1, Math.floor(Number(maxDim) || 1920))
        const cap = Math.max(1, Math.floor(Number(maxBytes) || 10 * 1024 * 1024))
        const res = await withTimeoutAndAbort(
          win.webContents.executeJavaScript(`window.__pcUseGrabFrame(${dim}, ${cap})`, false),
          frameTimeout,
          'Screen capture timed out grabbing frame.',
          grabSignal
        )
        if (!res || res.ended) {
          close()
          onEnded?.()
          return { ended: true }
        }
        if (res.oversized) {
          throw Error(`Screenshot exceeds maximum allowed size (${cap} bytes).`)
        }
        const png = Buffer.from(String(res.base64 || ''), 'base64')
        if (!png.length) {
          close()
          onEnded?.()
          return { ended: true }
        }
        if (png.length > cap) {
          throw Error(`Screenshot exceeds maximum allowed size (${cap} bytes).`)
        }
        return { png }
      },
      close,
    }
  } catch (err) {
    close()
    throw err
  }
}

class ScreenCaptureSessions {
  constructor({ onChange, createSession } = {}) {
    this.sessions = new Map()
    this.onChange = typeof onChange === 'function' ? onChange : () => {}
    this._createSession = typeof createSession === 'function' ? createSession : createElectronPipeWireSession
  }

  isSupported(electron) {
    if (this._createSession !== createElectronPipeWireSession) return true
    return Boolean(
      electron &&
      typeof electron.BrowserWindow === 'function' &&
      electron.session &&
      typeof electron.session.fromPartition === 'function'
    )
  }

  list() {
    return [...this.sessions.values()]
      .filter(s => s.active)
      .map(({ id, client, started }) => ({ id, client, started }))
  }

  _ownerKey(scope = {}) {
    return JSON.stringify([String(scope.id || 'default'), String(scope.channel || 'local')])
  }

  releaseKey(key) {
    const entry = this.sessions.get(key)
    if (!entry) return false
    this.sessions.delete(key)
    const wasActive = entry.active
    entry.active = false
    try { entry.backend?.close?.() } catch {}
    entry.backend = null
    if (wasActive) this.onChange()
    return true
  }

  clear(matches) {
    let changed = false
    for (const [key, entry] of [...this.sessions]) {
      if (matches && !matches(entry)) continue
      this.sessions.delete(key)
      if (entry.active) changed = true
      entry.active = false
      try { entry.backend?.close?.() } catch {}
      entry.backend = null
    }
    if (changed) this.onChange()
  }

  async capture(electron, scope = {}, { maxDim = 1920, maxBytes = 10 * 1024 * 1024, signal, startTimeoutMs, frameTimeoutMs } = {}) {
    if (signal?.aborted) {
      throw Object.assign(Error('Screen capture cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' })
    }
    const key = this._ownerKey(scope)

    // Reuse an active or starting session for this connection/channel.
    const existing = this.sessions.get(key)
    if (existing) {
      if (existing.starting) {
        await existing.starting
      }
      if (signal?.aborted) {
        throw Object.assign(Error('Screen capture cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' })
      }
      if (existing.active && existing.backend && this.sessions.get(key) === existing) {
        const res = await existing.backend.grabFrame({
          maxDim,
          maxBytes,
          timeoutMs: frameTimeoutMs ?? FRAME_TIMEOUT_MS,
          signal,
        })
        if (res && res.png) return res.png
        this.releaseKey(key)
      }
    }

    // Start a fresh user-authorized PipeWire capture session.
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value
      if (oldest !== undefined) this.releaseKey(oldest)
    }

    const entry = {
      id: scope.id || 'default',
      channel: scope.channel || 'local',
      client: scope.client || 'Assistant',
      started: Date.now(),
      active: false,
      backend: null,
      starting: null,
    }

    entry.starting = (async () => {
      const backend = await this._createSession({
        electron,
        signal,
        timeoutMs: startTimeoutMs ?? START_TIMEOUT_MS,
        onEnded: () => this.releaseKey(key),
      })
      if (this.sessions.get(key) !== entry || signal?.aborted) {
        try { backend.close() } catch {}
        throw Object.assign(Error('Screen capture cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' })
      }
      entry.backend = backend
      entry.active = true
      entry.starting = null
      this.onChange()
    })()

    this.sessions.set(key, entry)
    try {
      await entry.starting
    } catch (err) {
      if (this.sessions.get(key) === entry) this.releaseKey(key)
      throw err
    }

    if (signal?.aborted || this.sessions.get(key) !== entry || !entry.backend) {
      throw Object.assign(Error('Screen capture cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' })
    }

    const res = await entry.backend.grabFrame({
      maxDim,
      maxBytes,
      timeoutMs: frameTimeoutMs ?? FRAME_TIMEOUT_MS,
      signal,
    })
    if (!res || !res.png) {
      this.releaseKey(key)
      throw Error('Screen capture was denied or cancelled in the Wayland portal.')
    }
    return res.png
  }
}

module.exports = {
  ScreenCaptureSessions,
  createElectronPipeWireSession,
  CAPTURE_PAGE,
}
