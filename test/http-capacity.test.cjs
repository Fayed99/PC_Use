'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const http = require('node:http')
const { Duplex, PassThrough } = require('node:stream')

const { Control } = require('../src/core/control.cjs')
const { createService } = require('../src/connectivity/server.cjs')

function makeInMemoryRequester(app) {
  return function openRequest(url, { method = 'POST', headers = {}, body = null, keepOpen = false } = {}) {
    const u = new URL(url)
    const incoming = new PassThrough()
    const outgoing = new PassThrough()
    const client = Duplex.from({ readable: outgoing, writable: incoming })
    const server = Duplex.from({ readable: incoming, writable: outgoing })
    for (const s of [client, server]) {
      Object.assign(s, {
        remoteAddress: '127.0.0.1',
        setTimeout() { return this },
        setNoDelay() { return this },
        setKeepAlive() { return this },
        destroySoon() { this.end() },
      })
    }
    const listener = http.createServer(app)
    listener.emit('connection', server)

    let req
    const response = new Promise((resolve, reject) => {
      req = http.request(
        u,
        {
          method,
          headers: { host: u.host, connection: 'close', ...headers },
          createConnection: () => client,
        },
        res => {
          const chunks = []
          res.on('data', c => chunks.push(c))
          res.on('end', () => {
            listener.close()
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            })
          })
        }
      )
      req.on('error', err => {
        listener.close()
        reject(err)
      })
      if (keepOpen) {
        if (body) req.write(body)
      } else {
        req.end(body || '')
      }
    })

    return {
      response,
      finish(tail) { req.end(tail) },
      abort() {
        req.destroy()
        incoming.destroy()
        outgoing.destroy()
        listener.close()
      },
    }
  }
}

function makeControlWithClients() {
  const data = {
    folders: [{ id: 'w1', name: 'Work', root: process.cwd(), identity: 'dev:1', whole: false }],
    clients: [
      { id: 'c1', name: 'Client A', whole: false, volumes: [], rules: { w1: { read: 'allow' } } },
      { id: 'c2', name: 'Client B', whole: false, volumes: [], rules: { w1: { read: 'allow' } } },
      { id: 'c3', name: 'Client C', whole: false, volumes: [], rules: { w1: { read: 'allow' } } },
    ],
    log: [],
    origin: '',
  }
  const c = new Control(data)
  c.paused = false
  return c
}

test('POST /mcp enforces per-connection max 5 and global max 10 concurrent bodies before parsing, with 429 Retry-After and cleanup on close', async t => {
  const c = makeControlWithClients()
  const svc = createService(c, 47663)
  const open = makeInMemoryRequester(svc.app)

  const tokA = svc.localToken('c1')
  const tokB = svc.localToken('c2')
  const tokC = svc.localToken('c3')
  const mcpUrl = `${svc.local}/mcp`

  const openHandles = []
  t.after(() => {
    for (const h of openHandles) {
      try { h.abort() } catch {}
    }
  })

  // Helper: open a POST /mcp with declared Content-Length > sent bytes so express.json waits on body stream
  const openStalled = token => {
    const h = open(mcpUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'content-length': '64',
      },
      body: '{"jsonrpc":"2.0"',
      keepOpen: true,
    })
    h.response.catch(() => {})
    openHandles.push(h)
    return h
  }

  // 1. Hold 5 concurrent POST /mcp bodies for Client A
  const heldA = Array.from({ length: 5 }, () => openStalled(tokA))
  await new Promise(r => setTimeout(r, 30))

  // 6th request from Client A must immediately return 429 with Retry-After before body parsing
  const sixthHandle = open(mcpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokA}`,
      'content-type': 'application/json',
      'content-length': '64',
    },
    body: '{"partial":true',
    keepOpen: true,
  })
  openHandles.push(sixthHandle)
  const sixthA = await Promise.race([
    sixthHandle.response,
    new Promise((_, reject) => setTimeout(() => reject(Error('Expected immediate 429 on 6th per-connection request')), 300)),
  ])
  a.equal(sixthA.status, 429)
  a.ok(sixthA.headers['retry-after'], 'expected Retry-After header on 429')

  // 2. Client B can still hold 5 concurrent bodies (reaching global max 10)
  const heldB = Array.from({ length: 5 }, () => openStalled(tokB))
  await new Promise(r => setTimeout(r, 30))

  // Client C (0 active) hits global limit 10 -> 429 with Retry-After
  const eleventhHandle = open(mcpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokC}`,
      'content-type': 'application/json',
      'content-length': '64',
    },
    body: '{"partial":true',
    keepOpen: true,
  })
  openHandles.push(eleventhHandle)
  const eleventh = await Promise.race([
    eleventhHandle.response,
    new Promise((_, reject) => setTimeout(() => reject(Error('Expected immediate 429 on 11th global request')), 300)),
  ])
  a.equal(eleventh.status, 429)
  a.ok(eleventh.headers['retry-after'], 'expected Retry-After header on global 429')

  // 3. Abort one of Client A's in-flight requests -> slot released on close
  heldA[0].abort()
  await new Promise(r => setTimeout(r, 30))

  // Client A can now send a complete request (not 429 — reaches JSON parser / MCP handler)
  const afterRelease = await open(mcpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokA}`,
      'content-type': 'application/json',
      'content-length': '2',
    },
    body: '[]',
  }).response
  a.equal(afterRelease.status, 400) // Reached batch check after admission + body parsing

  // Clean up remaining open handles
  for (const h of [...heldA.slice(1), ...heldB]) h.abort()
})


test('an authenticated request still receiving its body cannot survive emergency stop and resume', async t => {
  const c = makeControlWithClients()
  const svc = createService(c, 47663)
  t.after(() => svc.reset())
  const token = svc.localToken('c1')
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
  const open = makeInMemoryRequester(svc.app)
  const h = open(svc.local + '/mcp', {
    headers: {
      authorization: 'Bearer ' + token,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
    },
    body: body.slice(0, -1),
    keepOpen: true,
  })
  t.after(() => h.abort())
  await new Promise(resolve => setImmediate(resolve))
  require('../src/core/emergency.cjs').stopSharing(c, { stop() {} }, { isDestroyed: () => true }, svc)
  c.pause(false)
  h.finish(body.slice(-1))
  a.equal((await h.response).status, 401)
  a.equal(c.client('c1').last, undefined)
})
