'use strict'

const https = require('node:https')
const dns = require('node:dns')
const net = require('node:net')

const MAX_URL_LEN = 2048
const MAX_RESPONSE_BYTES = 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

function makeAbortError() {
  return Object.assign(Error('The operation was aborted.'), { name: 'AbortError', code: 'ABORT_ERR' })
}

function ipv4ToInt(ip) {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let acc = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const n = Number(part)
    if (n < 0 || n > 255) return null
    acc = (acc * 256) + n
  }
  return acc >>> 0
}

function isPublicIpv4(ip) {
  const n = ipv4ToInt(ip)
  if (n === null) return false
  const a = (n >>> 24) & 0xff
  const b = (n >>> 16) & 0xff
  const c = (n >>> 8) & 0xff

  if (a === 0) return false                           // 0.0.0.0/8
  if (a === 10) return false                          // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return false  // 100.64.0.0/10 CGNAT
  if (a === 127) return false                         // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false            // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return false   // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return false   // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return false   // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return false            // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return false // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return false  // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false   // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return false                          // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return true
}

function expandIpv6(raw) {
  let ip = raw.toLowerCase()
  const zoneIdx = ip.indexOf('%')
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx)

  // Convert trailing dotted IPv4 (e.g. ::ffff:127.0.0.1) to two 16-bit hex groups.
  const lastColon = ip.lastIndexOf(':')
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToInt(ip.slice(lastColon + 1))
    if (v4 === null) return null
    const hi = ((v4 >>> 16) & 0xffff).toString(16)
    const lo = (v4 & 0xffff).toString(16)
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`
  }

  const halves = ip.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - (left.length + right.length)
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null

  const groups = [...left, ...Array(missing).fill('0'), ...right]
  if (groups.length !== 8) return null
  const nums = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    nums.push(parseInt(g, 16))
  }
  return nums
}

function isPublicIpv6(ip) {
  const g = expandIpv6(ip)
  if (!g) return false

  // IPv4-mapped (::ffff:0:0/96) -> must be public IPv4
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    const v4 = `${(g[6] >>> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >>> 8) & 0xff}.${g[7] & 0xff}`
    return isPublicIpv4(v4)
  }

  // Only allow Global Unicast (2000::/3), excluding special/documentation/6to4/NAT64 ranges.
  if ((g[0] & 0xe000) !== 0x2000) return false
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false // 2001:db8::/32 documentation
  if (g[0] === 0x2001 && g[1] < 0x0200) return false // IETF assignments, including Teredo and benchmarking
  if (g[0] === 0x2002) return false // 6to4 (can embed private IPv4)
  if (g[0] === 0x3fff && g[1] < 0x1000) return false // 3fff::/20 documentation
  return true
}

function isPublicIp(ip) {
  if (typeof ip !== 'string' || !ip) return false
  const bare = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip
  const kind = net.isIP(bare)
  if (kind === 4) return isPublicIpv4(bare)
  if (kind === 6) return isPublicIpv6(bare)
  return false
}

function validateEndpoint(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl || rawUrl.length > MAX_URL_LEN) {
    throw Error('Invalid upstream URL.')
  }
  if (/[\x00-\x1f\x7f\s]/.test(rawUrl)) {
    throw Error('Invalid upstream URL: whitespace or control characters are not allowed.')
  }
  if (rawUrl.includes('?') || rawUrl.includes('#')) {
    throw Error('Upstream URL must not contain query parameters or fragments.')
  }

  let u
  try {
    u = new URL(rawUrl)
  } catch {
    throw Error('Invalid upstream URL.')
  }

  if (u.protocol !== 'https:') {
    throw Error('Upstream URL must use https.')
  }
  if (u.username || u.password) {
    throw Error('Upstream URL must not contain credentials.')
  }
  if (u.port !== '' && u.port !== '443') {
    throw Error('Upstream URL must use standard HTTPS port 443.')
  }
  if (u.search || u.hash) {
    throw Error('Upstream URL must not contain query parameters or fragments.')
  }

  const host = u.hostname.toLowerCase()
  const bareHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (!bareHost) {
    throw Error('Upstream URL must include a hostname.')
  }

  const ipKind = net.isIP(bareHost)
  if (ipKind !== 0) {
    if (!isPublicIp(bareHost)) {
      throw Error('Upstream URL must target a public IP address.')
    }
  } else {
    if (
      bareHost === 'localhost' ||
      bareHost.endsWith('.localhost') ||
      bareHost.endsWith('.local') ||
      bareHost.endsWith('.internal') ||
      bareHost.endsWith('.home.arpa') ||
      !bareHost.includes('.') ||
      bareHost.endsWith('.')
    ) {
      throw Error('Upstream URL must target a public hostname.')
    }
  }

  return u.href
}

function normalizeHeaders(input) {
  const out = {}
  if (!input) return out
  if (typeof input.forEach === 'function') {
    input.forEach((value, key) => {
      out[String(key).toLowerCase()] = String(value)
    })
    return out
  }
  if (Array.isArray(input)) {
    for (const pair of input) {
      if (Array.isArray(pair) && pair.length >= 2) {
        out[String(pair[0]).toLowerCase()] = String(pair[1])
      }
    }
    return out
  }
  if (typeof input === 'object') {
    for (const [k, v] of Object.entries(input)) {
      if (v !== undefined) out[String(k).toLowerCase()] = String(v)
    }
  }
  return out
}

function normalizeBody(body) {
  if (body === undefined || body === null) return null
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  if (Buffer.isBuffer(body)) return body
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  throw Error('Unsupported request body type.')
}

function createSafeFetch(deps = {}) {
  const lookupFn = deps.lookup || (host => dns.promises.lookup(host, { all: true, verbatim: true }))
  const requestFn = deps.request || https.request
  const defaultTimeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : DEFAULT_TIMEOUT_MS
  const maxBytes = Number(deps.maxResponseBytes) > 0 ? Number(deps.maxResponseBytes) : MAX_RESPONSE_BYTES

  return async function safeFetch(input, init = {}) {
    const rawUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input && typeof input.url === 'string'
          ? input.url
          : ''

    const signal = init && init.signal ? init.signal : null
    if (signal && signal.aborted) {
      throw makeAbortError()
    }

    const normalized = validateEndpoint(rawUrl)
    const u = new URL(normalized)
    const bareHost = u.hostname.startsWith('[') && u.hostname.endsWith(']')
      ? u.hostname.slice(1, -1)
      : u.hostname

    let pinned
    const ipKind = net.isIP(bareHost)
    if (ipKind !== 0) {
      if (!isPublicIp(bareHost)) throw Error('Upstream target IP is not public.')
      pinned = { address: bareHost, family: ipKind }
    } else {
      let records
      try {
        records = await lookupFn(bareHost)
      } catch {
        throw Error('Could not resolve upstream hostname.')
      }
      if (!Array.isArray(records) || records.length === 0) {
        throw Error('Could not resolve upstream hostname.')
      }
      // Reject mixed DNS: every resolved address must be public.
      for (const rec of records) {
        if (!rec || !isPublicIp(rec.address)) {
          throw Error('Upstream hostname resolved to a private or reserved IP address.')
        }
      }
      pinned = { address: records[0].address, family: records[0].family || net.isIP(records[0].address) }
    }

    if (signal && signal.aborted) {
      throw makeAbortError()
    }

    const method = typeof init?.method === 'string' && init.method.trim()
      ? init.method.trim().toUpperCase()
      : 'GET'
    const headers = normalizeHeaders(init?.headers)
    delete headers['proxy-authorization']
    delete headers['proxy-connection']
    const bodyBuf = normalizeBody(init?.body)
    if (bodyBuf !== null && headers['content-length'] === undefined) {
      headers['content-length'] = String(bodyBuf.length)
    }

    const timeoutMs = Number(init?.timeoutMs) > 0 ? Number(init.timeoutMs) : defaultTimeoutMs

    return new Promise((resolve, reject) => {
      let settled = false
      let timer = null
      let req = null

      const finishReject = err => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onPreResponseAbort)
        reject(err)
      }

      const onPreResponseAbort = () => {
        const err = makeAbortError()
        try { req?.destroy(err) } catch {}
        finishReject(err)
      }

      if (signal) {
        signal.addEventListener('abort', onPreResponseAbort, { once: true })
      }

      timer = setTimeout(() => {
        const err = Error('Upstream request timed out.')
        try { req?.destroy(err) } catch {}
        finishReject(err)
      }, timeoutMs)

      const pinnedLookup = (_hostname, opts, cb) => {
        const callback = typeof opts === 'function' ? opts : cb
        if (opts && typeof opts === 'object' && opts.all) {
          callback(null, [{ address: pinned.address, family: pinned.family }])
        } else {
          callback(null, pinned.address, pinned.family)
        }
      }

      try {
        req = requestFn(
          {
            protocol: 'https:',
            hostname: bareHost,
            port: 443,
            path: u.pathname || '/',
            method,
            headers,
            servername: bareHost,
            agent: false,
            lookup: pinnedLookup,
          },
          res => {
            if (settled) {
              try { res.destroy() } catch {}
              return
            }
            if (timer) clearTimeout(timer)
            if (signal) signal.removeEventListener('abort', onPreResponseAbort)

            const status = res.statusCode || 500
            if (status >= 300 && status < 400) {
              try { res.destroy() } catch {}
              try { req.destroy() } catch {}
              settled = true
              return reject(Error('Redirects are not allowed.'))
            }

            const clHeader = res.headers && res.headers['content-length']
            if (clHeader !== undefined && Number(clHeader) > maxBytes) {
              try { res.destroy() } catch {}
              try { req.destroy() } catch {}
              settled = true
              return reject(Error('Response exceeds maximum allowed size (1 MiB).'))
            }

            const respHeaders = new Headers()
            if (res.headers && typeof res.headers === 'object') {
              for (const [k, v] of Object.entries(res.headers)) {
                if (Array.isArray(v)) {
                  for (const item of v) respHeaders.append(k, String(item))
                } else if (v !== undefined) {
                  respHeaders.set(k, String(v))
                }
              }
            }

            if (NULL_BODY_STATUSES.has(status)) {
              try { res.resume() } catch {}
              settled = true
              return resolve(new Response(null, { status, statusText: res.statusMessage || '', headers: respHeaders }))
            }

            let totalBytes = 0
            let streamClosed = false
            const stream = new ReadableStream({
              start(controller) {
                const cleanupStream = () => {
                  streamClosed = true
                  if (signal) signal.removeEventListener('abort', onStreamAbort)
                }
                const failStream = err => {
                  if (streamClosed) return
                  cleanupStream()
                  try { res.destroy() } catch {}
                  try { req.destroy() } catch {}
                  controller.error(err)
                }
                const onStreamAbort = () => failStream(makeAbortError())

                if (signal) {
                  if (signal.aborted) return onStreamAbort()
                  signal.addEventListener('abort', onStreamAbort, { once: true })
                }

                res.on('data', chunk => {
                  if (streamClosed) return
                  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
                  totalBytes += buf.length
                  if (totalBytes > maxBytes) {
                    return failStream(Error('Response exceeds maximum allowed size (1 MiB).'))
                  }
                  controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength))
                })

                res.once('end', () => {
                  if (streamClosed) return
                  cleanupStream()
                  controller.close()
                })

                res.once('error', err => failStream(err))
              },
              cancel() {
                streamClosed = true
                try { res.destroy() } catch {}
                try { req.destroy() } catch {}
              },
            })

            settled = true
            resolve(new Response(stream, { status, statusText: res.statusMessage || '', headers: respHeaders }))
          }
        )
      } catch (err) {
        return finishReject(err)
      }

      req.once('error', err => {
        if (signal && signal.aborted) return finishReject(makeAbortError())
        finishReject(err)
      })

      if (bodyBuf !== null) req.end(bodyBuf)
      else req.end()
    })
  }
}

const safeFetch = createSafeFetch()

module.exports = {
  safeFetch,
  validateEndpoint,
  createSafeFetch,
  _internal: {
    isPublicIpv4,
    isPublicIpv6,
    isPublicIp,
    MAX_RESPONSE_BYTES,
  },
}
