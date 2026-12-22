'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')

const { safeFetch, validateEndpoint, createSafeFetch, _internal } = require('../src/integrations/upstream-http.cjs')

function makeMockHttps(handler) {
  const requests = []
  const request = (options, cb) => {
    const req = new EventEmitter()
    req.destroyed = false
    req.written = []
    req.write = chunk => { req.written.push(Buffer.from(chunk)); return true }
    req.end = chunk => {
      if (chunk !== undefined) req.written.push(Buffer.from(chunk))
      requests.push({ options, req })
      queueMicrotask(() => handler(options, req, cb))
    }
    req.destroy = err => {
      if (req.destroyed) return
      req.destroyed = true
      if (err) queueMicrotask(() => req.emit('error', err))
    }
    return req
  }
  return { requests, request }
}

function makeMockResponse({ statusCode = 200, statusMessage = 'OK', headers = {} } = {}) {
  const res = new PassThrough()
  res.statusCode = statusCode
  res.statusMessage = statusMessage
  res.headers = headers
  return res
}

test('validateEndpoint enforces strict public HTTPS port 443 and rejects credentials, query, hash, and private hosts', () => {
  a.equal(validateEndpoint('https://api.example.com/mcp'), 'https://api.example.com/mcp')
  a.equal(validateEndpoint('https://api.example.com:443/v1/sse'), 'https://api.example.com/v1/sse')

  const invalid = [
    '',
    'http://api.example.com/mcp',
    'https://api.example.com:8443/mcp',
    'https://user:pass@api.example.com/mcp',
    'https://user@api.example.com/mcp',
    'https://api.example.com/mcp?foo=bar',
    'https://api.example.com/mcp?',
    'https://api.example.com/mcp#frag',
    'https://api.example.com/mcp#',
    'https://localhost/mcp',
    'https://sub.localhost/mcp',
    'https://printer.local/mcp',
    'https://intranet/mcp',
    'https://127.0.0.1/mcp',
    'https://10.0.0.1/mcp',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/mcp',
    'https://[::ffff:127.0.0.1]/mcp',
    'https://[fc00::1]/mcp',
  ]
  for (const url of invalid) {
    a.throws(() => validateEndpoint(url), `Expected validateEndpoint to reject: ${url}`)
  }
})

test('IP filter rejects private, loopback, link-local, CGNAT, multicast, reserved, and IPv4-mapped IPv6 addresses', () => {
  for (const pub of ['93.184.216.34', '1.1.1.1', '8.8.8.8', '2606:4700:4700::1111']) {
    a.equal(_internal.isPublicIp(pub), true, `expected public: ${pub}`)
  }
  const blocked = [
    '0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254',
    '172.16.0.1', '172.31.255.255', '192.0.2.1', '192.168.1.1', '198.18.0.1',
    '203.0.113.5', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:10.1.2.3', '::ffff:169.254.169.254',
    '::ffff:7f00:1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '2001:db8::1',
    '64:ff9b::127.0.0.1', '2002:7f00:1::',
  ]
  for (const ip of blocked) {
    a.equal(_internal.isPublicIp(ip), false, `expected blocked: ${ip}`)
  }
})

test('safeFetch rejects mixed DNS (public + private) without attempting any network connection', async () => {
  let connected = false
  const fetchFn = createSafeFetch({
    lookup: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ],
    request: () => {
      connected = true
      throw Error('should not connect')
    },
  })

  await a.rejects(fetchFn('https://mixed.example.com/mcp'), /private|reserved|mixed|public/i)
  a.equal(connected, false)
})

test('safeFetch pins DNS, disables proxy agent, returns Web Response for JSON and 204', async () => {
  const { requests, request } = makeMockHttps((options, _req, cb) => {
    if (options.path === '/empty') {
      const res = makeMockResponse({ statusCode: 204, statusMessage: 'No Content' })
      cb(res)
      res.end()
      return
    }
    const res = makeMockResponse({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
    })
    cb(res)
    res.end(JSON.stringify({ ok: true }))
  })

  const fetchFn = createSafeFetch({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request,
  })

  const res = await fetchFn('https://api.example.com/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0' }),
  })
  a.equal(res.status, 200)
  a.deepEqual(await res.json(), { ok: true })

  // Verify DNS pinning and no-proxy options
  const opts = requests[0].options
  a.equal(opts.hostname, 'api.example.com')
  a.equal(opts.port, 443)
  a.equal(opts.servername, 'api.example.com')
  a.equal(opts.agent, false)
  a.equal(typeof opts.lookup, 'function')
  await new Promise((resolve, reject) => {
    opts.lookup('api.example.com', {}, (err, addr, fam) => {
      if (err) return reject(err)
      a.equal(addr, '93.184.216.34')
      a.equal(fam, 4)
      resolve()
    })
  })

  const empty = await fetchFn('https://api.example.com/empty')
  a.equal(empty.status, 204)
})

test('safeFetch rejects redirects and enforces 1 MiB cap on Content-Length and streaming SSE responses', async () => {
  // 1. Redirect rejected
  const redirFetch = createSafeFetch({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: makeMockHttps((_o, _r, cb) => {
      const res = makeMockResponse({ statusCode: 302, headers: { location: 'https://other.example.com/' } })
      cb(res)
      res.end()
    }).request,
  })
  await a.rejects(redirFetch('https://api.example.com/mcp', { redirect: 'follow' }), /redirect/i)

  // 2. Content-Length > 1 MiB rejected immediately
  const bigHeaderFetch = createSafeFetch({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: makeMockHttps((_o, _r, cb) => {
      const res = makeMockResponse({ statusCode: 200, headers: { 'content-length': String(1024 * 1024 + 1) } })
      cb(res)
    }).request,
  })
  await a.rejects(bigHeaderFetch('https://api.example.com/mcp'), /1 MiB|size/i)

  // 3. Streaming SSE works within 1 MiB and errors when exceeding 1 MiB
  const sseFetch = createSafeFetch({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: makeMockHttps((options, _r, cb) => {
      const res = makeMockResponse({ statusCode: 200, headers: { 'content-type': 'text/event-stream' } })
      cb(res)
      if (options.path === '/sse-ok') {
        res.write('data: {"n":1}\n\n')
        res.write('data: {"n":2}\n\n')
        res.end()
      } else {
        res.write(Buffer.alloc(600 * 1024, 97))
        res.write(Buffer.alloc(600 * 1024, 98))
        res.end()
      }
    }).request,
  })

  const sseOk = await sseFetch('https://api.example.com/sse-ok')
  a.equal(sseOk.headers.get('content-type'), 'text/event-stream')
  const reader = sseOk.body.getReader()
  let received = ''
  const dec = new TextDecoder()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    received += dec.decode(value, { stream: true })
  }
  a.match(received, /"n":1/)
  a.match(received, /"n":2/)

  const sseTooBig = await sseFetch('https://api.example.com/sse-big')
  await a.rejects(sseTooBig.text(), /1 MiB|size/i)
})

test('safeFetch enforces AbortSignal (pre-aborted and in-flight) and request timeout', async () => {
  // Pre-aborted
  const ac0 = new AbortController()
  ac0.abort()
  await a.rejects(safeFetch('https://api.example.com/mcp', { signal: ac0.signal }), /abort/i)

  // In-flight abort
  const ac1 = new AbortController()
  let destroyedReq = false
  const hangFetch = createSafeFetch({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: makeMockHttps((_o, req) => {
      req.on('error', () => { destroyedReq = true })
    }).request,
  })
  const p = hangFetch('https://api.example.com/mcp', { signal: ac1.signal })
  setTimeout(() => ac1.abort(), 15)
  await a.rejects(p, /abort/i)
  a.equal(destroyedReq, true)

  // Timeout
  const timeoutFetch = createSafeFetch({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: makeMockHttps(() => {}).request,
    timeoutMs: 30,
  })
  await a.rejects(timeoutFetch('https://api.example.com/mcp'), /timed out/i)
})
test('rejects tunnel and benchmarking IPv6 destinations',()=>{
 for(const ip of ['2001:0:1234::1','2001:2::1'])a.throws(()=>validateEndpoint('https://['+ip+']/mcp'))
})
