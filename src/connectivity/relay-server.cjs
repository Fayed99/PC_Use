'use strict'

const crypto = require('node:crypto')
const http = require('node:http')
const { WebSocketServer } = require('ws')
const { parseRequest, parseResponse, allowedRoute, MAX_FRAME } = require('./relay-protocol.cjs')

const CONNECT_PATH = '/_pcuse/connect'
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const MAX_RAW_BODY = 8 * 1024 * 1024
const MAX_CONCURRENT = 8
const DEFAULT_REQUEST_TIMEOUT_MS = 150_000
const DEFAULT_PING_INTERVAL_MS = 25_000
const WS_OPEN = 1

const STRIPPED_REQ_HEADERS = new Set([
  'host',
  'cookie',
  'forwarded',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'proxy-authorization',
  'proxy-connection',
])

const STRIPPED_RES_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'proxy-authenticate',
  'set-cookie',
])

function validateOrigin(origin) {
  if (typeof origin !== 'string' || !origin) {
    throw Error('Relay origin is required.')
  }
  let u
  try {
    u = new URL(origin)
  } catch {
    throw Error('Invalid relay origin.')
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.origin !== origin) {
    throw Error('Relay origin must be a bare https origin.')
  }
  return u.host.toLowerCase()
}

function validateToken(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
    throw Error('Relay token must be 43 base64url characters.')
  }
  return Buffer.from(`Bearer ${token}`, 'utf8')
}

function timingSafeAuthEqual(headerValue, expectedBuf) {
  if (typeof headerValue !== 'string') return false
  const provided = Buffer.from(headerValue, 'utf8')
  if (provided.length !== expectedBuf.length) return false
  return crypto.timingSafeEqual(provided, expectedBuf)
}

function rejectUpgrade(socket, statusLine) {
  try {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`)
  } catch {}
  try {
    socket.destroy()
  } catch {}
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const cl = req.headers['content-length']
    if (cl !== undefined) {
      const n = Number(cl)
      if (!Number.isFinite(n) || n < 0 || n > maxBytes) {
        return reject(Object.assign(Error('Payload too large'), { status: 413 }))
      }
    }

    const chunks = []
    let total = 0
    let done = false

    const finish = (err, buf) => {
      if (done) return
      done = true
      req.removeListener('data', onData)
      req.removeListener('end', onEnd)
      req.removeListener('error', onErr)
      req.removeListener('aborted', onAbort)
      if (err) reject(err)
      else resolve(buf)
    }

    const onData = chunk => {
      total += chunk.length
      if (total > maxBytes) {
        req.pause()
        return finish(Object.assign(Error('Payload too large'), { status: 413 }))
      }
      chunks.push(chunk)
    }
    const onEnd = () => finish(null, Buffer.concat(chunks, total))
    const onErr = () => finish(Object.assign(Error('Bad request'), { status: 400 }))
    const onAbort = () => finish(Object.assign(Error('Aborted'), { status: 499 }))

    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', onErr)
    req.once('aborted', onAbort)
  })
}

function sanitizeRequestHeaders(rawHeaders) {
  const out = {}
  if (!rawHeaders || typeof rawHeaders !== 'object') return out
  for (const [k, v] of Object.entries(rawHeaders)) {
    const lk = k.toLowerCase()
    if (STRIPPED_REQ_HEADERS.has(lk) || lk.startsWith('x-forwarded-')) continue
    if (Array.isArray(v)) out[lk] = v.join(', ')
    else if (v !== undefined) out[lk] = String(v)
  }
  return out
}

function sanitizeResponseHeaders(rawHeaders) {
  const out = {}
  if (!rawHeaders || typeof rawHeaders !== 'object') return out
  for (const [k, v] of Object.entries(rawHeaders)) {
    const lk = k.toLowerCase()
    if (STRIPPED_RES_HEADERS.has(lk)) continue
    if (v !== undefined) out[lk] = String(v)
  }
  return out
}

function createRelay(options = {}) {
  if (!options || typeof options !== 'object') {
    throw Error('Relay options are required.')
  }
  const expectedHost = validateOrigin(options.origin)
  const expectedAuthBuf = validateToken(options.token)
  const requestTimeoutMs = Number(options.requestTimeoutMs) > 0
    ? Number(options.requestTimeoutMs)
    : DEFAULT_REQUEST_TIMEOUT_MS
  const pingIntervalMs = Number(options.pingIntervalMs) > 0
    ? Number(options.pingIntervalMs)
    : DEFAULT_PING_INTERVAL_MS

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME })
  const server = http.createServer({requestTimeout: 30000, headersTimeout: 10000})
  server.maxConnections = 64

  let desktopWs = null
  let heartbeat = null
  let inFlight = 0
  const pending = new Map()

  function failAllPending(status, errorText) {
    for (const [id, entry] of pending) {
      pending.delete(id)
      clearTimeout(entry.timer)
      entry.finish(status, { error: errorText })
    }
  }

  function clearDesktop(ws) {
    if (desktopWs !== ws) return
    desktopWs = null
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    failAllPending(502, 'Bad gateway')
  }

  server.on('upgrade', (req, socket, head) => {
    const host = typeof req.headers.host === 'string' ? req.headers.host.toLowerCase() : ''
    if (req.url !== CONNECT_PATH) return rejectUpgrade(socket, '404 Not Found')
    if (host !== expectedHost) return rejectUpgrade(socket, '421 Misdirected Request')
    if (req.headers.origin !== undefined) return rejectUpgrade(socket, '403 Forbidden')
    if (!timingSafeAuthEqual(req.headers.authorization, expectedAuthBuf)) {
      return rejectUpgrade(socket, '401 Unauthorized')
    }
    if (desktopWs !== null) {
      return rejectUpgrade(socket, '409 Conflict')
    }

    wss.handleUpgrade(req, socket, head, ws => {
      if (desktopWs !== null) {
        try { ws.close(1008) } catch {}
        return
      }
      desktopWs = ws
      ws.isAlive = true

      ws.on('pong', () => {
        ws.isAlive = true
      })

      heartbeat = setInterval(() => {
        if (desktopWs !== ws) return
        if (!ws.isAlive) {
          ws.terminate()
          return
        }
        ws.isAlive = false
        try { ws.ping() } catch { ws.terminate() }
      }, pingIntervalMs)
      if (heartbeat.unref) heartbeat.unref()

      ws.on('message', raw => {
        let parsed
        try {
          const text = typeof raw === 'string' ? raw : raw.toString('utf8')
          parsed = parseResponse(JSON.parse(text))
        } catch {
          return
        }
        const entry = pending.get(parsed.id)
        if (!entry) return
        pending.delete(parsed.id)
        clearTimeout(entry.timer)
        entry.respond(parsed)
      })

      ws.once('close', () => clearDesktop(ws))
      ws.once('error', () => {
        clearDesktop(ws)
        try { ws.terminate() } catch {}
      })
    })
  })

  server.on('request', async (req, res) => {
    const host = typeof req.headers.host === 'string' ? req.headers.host.toLowerCase() : ''
    if (host !== expectedHost) {
      return sendJson(res, 421, { error: 'Misdirected request' })
    }
    if (req.url === CONNECT_PATH) {
      return sendJson(res, 404, { error: 'Not found' })
    }
    if (!allowedRoute(req.method, req.url)) {
      return sendJson(res, 404, { error: 'Not found' })
    }
    if (!desktopWs || desktopWs.readyState !== WS_OPEN) {
      return sendJson(res, 503, { error: 'Offline' })
    }
    if (inFlight >= MAX_CONCURRENT) {
      return sendJson(res, 429, { error: 'Busy' })
    }

    const ws = desktopWs
    inFlight += 1
    let released = false
    const release = () => {
      if (released) return
      released = true
      inFlight = Math.max(0, inFlight - 1)
    }

    let rawBody
    try {
      rawBody = await readRawBody(req, MAX_RAW_BODY)
    } catch (err) {
      release()
      const status = err && err.status ? err.status : 400
      if (status === 499) return
      return sendJson(res, status, { error: status === 413 ? 'Payload too large' : 'Bad request' })
    }

    let frame
    try {
      frame = parseRequest({
        id: crypto.randomUUID(),
        method: req.method,
        path: req.url,
        headers: sanitizeRequestHeaders(req.headers),
        body: rawBody.toString('base64'),
      })
    } catch {
      release()
      return sendJson(res, 400, { error: 'Bad request' })
    }

    if (ws !== desktopWs || ws.readyState !== WS_OPEN) {
      release()
      return sendJson(res, 503, { error: 'Offline' })
    }

    const encoded = JSON.stringify(frame)
    if (Buffer.byteLength(encoded, 'utf8') > MAX_FRAME) {
      release()
      return sendJson(res, 413, { error: 'Payload too large' })
    }

    const onClientClose = () => {
      const entry = pending.get(frame.id)
      if (!entry) return
      pending.delete(frame.id)
      clearTimeout(entry.timer)
      release()
    }
    res.once('close', onClientClose)

    const timer = setTimeout(() => {
      if (!pending.delete(frame.id)) return
      res.removeListener('close', onClientClose)
      release()
      sendJson(res, 504, { error: 'Gateway timeout' })
    }, requestTimeoutMs)

    pending.set(frame.id, {
      timer,
      finish(status, payload) {
        res.removeListener('close', onClientClose)
        release()
        sendJson(res, status, payload)
      },
      respond(respFrame) {
        res.removeListener('close', onClientClose)
        release()
        if (res.writableEnded || res.destroyed) return
        const outBuf = respFrame.body ? Buffer.from(respFrame.body, 'base64') : Buffer.alloc(0)
        const outHeaders = sanitizeResponseHeaders(respFrame.headers)
        outHeaders['content-length'] = String(outBuf.length)
        res.writeHead(respFrame.status, outHeaders)
        res.end(outBuf)
      },
    })

    try {
      ws.send(encoded)
    } catch {
      const entry = pending.get(frame.id)
      if (entry) {
        pending.delete(frame.id)
        clearTimeout(entry.timer)
        entry.finish(502, { error: 'Bad gateway' })
      }
    }
  })

  const origClose = server.close.bind(server)
  server.close = function closeRelay(cb) {
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    failAllPending(503, 'Offline')
    if (desktopWs) {
      try { desktopWs.terminate() } catch {}
      desktopWs = null
    }
    try { wss.close() } catch {}
    return origClose(cb)
  }

  return server
}

module.exports = { createRelay }
