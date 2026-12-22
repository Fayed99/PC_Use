'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const crypto = require('node:crypto')
const http = require('node:http')
const WebSocket = require('ws')

const { createRelay } = require('../src/connectivity/relay-server.cjs')

const ORIGIN = 'https://relay.example.test'
const HOST = 'relay.example.test'
const TOKEN = crypto.randomBytes(32).toString('base64url')

async function startRelay(opts = {}) {
  const server = createRelay({ origin: ORIGIN, token: TOKEN, ...opts })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    server,
    port,
    close: () => new Promise(resolve => {
      server.close(resolve)
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    }),
  }
}

function httpReq(port, { method = 'GET', path = '/mcp', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers: { host: HOST, ...headers } },
      res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
      }
    )
    req.on('error', reject)
    if (body !== null) req.end(body)
    else req.end()
  })
}

function connectWs(port, { path = '/_pcuse/connect', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
      headers: {
        host: HOST,
        authorization: `Bearer ${TOKEN}`,
        ...headers,
      },
    })
    ws.once('open', () => resolve(ws))
    ws.once('unexpected-response', (_req, res) => reject(Object.assign(Error(`HTTP ${res.statusCode}`), { status: res.statusCode })))
    ws.once('error', reject)
  })
}

test('createRelay validates origin and 43-char base64url token', () => {
  a.throws(() => createRelay({ origin: 'http://relay.example.test', token: TOKEN }), /origin/i)
  a.throws(() => createRelay({ origin: 'https://relay.example.test/extra', token: TOKEN }), /origin/i)
  a.throws(() => createRelay({ origin: ORIGIN, token: 'short' }), /token/i)
  a.throws(() => createRelay({ origin: ORIGIN, token: 'a'.repeat(42) + '+' }), /token/i)
})

test('WebSocket upgrade enforces exact Host, no Origin, timing-safe Bearer token, and single active client', async t => {
  const relay = await startRelay()
  t.after(() => relay.close())

  await a.rejects(connectWs(relay.port, { path: '/wrong' }), err => err.status === 404)
  await a.rejects(connectWs(relay.port, { headers: { host: 'evil.example.test' } }), err => err.status === 403 || err.status === 421)
  await a.rejects(connectWs(relay.port, { headers: { origin: ORIGIN } }), err => err.status === 403)
  await a.rejects(connectWs(relay.port, { headers: { authorization: 'Bearer ' + 'A'.repeat(43) } }), err => err.status === 401)
  await a.rejects(connectWs(relay.port, { headers: { authorization: '' } }), err => err.status === 401)

  const ws1 = await connectWs(relay.port)
  t.after(() => ws1.close())

  // Second desktop client rejected
  await a.rejects(connectWs(relay.port), err => err.status === 409)
})

test('forwards allowed HTTP requests without spoofed x-forwarded/cookies, returns 503 offline and 502 on disconnect', async t => {
  const relay = await startRelay()
  t.after(() => relay.close())

  // Offline -> 503
  const offline = await httpReq(relay.port, { method: 'POST', path: '/mcp', body: '{}' })
  a.equal(offline.status, 503)

  // Wrong Host -> rejected
  const badHost = await httpReq(relay.port, { headers: { host: 'spoof.example.test' }, path: '/mcp' })
  a.ok(badHost.status === 403 || badHost.status === 421)

  // Disallowed route -> 404
  const badRoute = await httpReq(relay.port, { method: 'GET', path: '/admin' })
  a.equal(badRoute.status, 404)

  const ws = await connectWs(relay.port)
  t.after(() => ws.close())

  let seenFrame = null
  ws.on('message', raw => {
    const req = JSON.parse(raw.toString('utf8'))
    seenFrame = req
    if (req.path === '/token') {
      ws.close() // simulate abrupt disconnect mid-request
      return
    }
    ws.send(JSON.stringify({
      id: req.id,
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ ok: true })).toString('base64'),
    }))
  })

  const res = await httpReq(relay.port, {
    method: 'POST',
    path: '/mcp',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '1.2.3.4',
      'x-forwarded-proto': 'http',
      cookie: 'session=secret',
    },
    body: JSON.stringify({ hello: 'world' }),
  })
  a.equal(res.status, 200)
  a.deepEqual(JSON.parse(res.body.toString('utf8')), { ok: true })
  a.equal(seenFrame.headers['x-forwarded-for'], undefined)
  a.equal(seenFrame.headers['x-forwarded-proto'], undefined)
  a.equal(seenFrame.headers['cookie'], undefined)
  a.equal(Buffer.from(seenFrame.body, 'base64').toString('utf8'), '{"hello":"world"}')

  // Disconnect mid-request -> 502, no retry
  const dropped = await httpReq(relay.port, { method: 'POST', path: '/token', body: 'x' })
  a.equal(dropped.status, 502)
})

test('enforces 8 MiB raw body cap, max 8 concurrent requests, and timeout without retries', async t => {
  const relay = await startRelay({ requestTimeoutMs: 60 })
  t.after(() => relay.close())

  const ws = await connectWs(relay.port)
  t.after(() => ws.close())

  // > 8 MiB rejected with 413
  const bigRes = await httpReq(relay.port, {
    method: 'POST',
    path: '/mcp',
    body: Buffer.alloc(8 * 1024 * 1024 + 1, 65),
  })
  a.equal(bigRes.status, 413)

  // Max 8 concurrent: 9th rejected with 429 while first 8 are pending
  let received = 0
  ws.on('message', () => { received += 1 })
  const inflight = Array.from({ length: 8 }, () => httpReq(relay.port, { method: 'POST', path: '/mcp', body: '{}' }))
  await new Promise(r => setTimeout(r, 15))
  const ninth = await httpReq(relay.port, { method: 'POST', path: '/mcp', body: '{}' })
  a.equal(ninth.status, 429)

  // First 8 time out cleanly with 504 and zero retries
  const results = await Promise.all(inflight)
  for (const r of results) a.equal(r.status, 504)
  a.equal(received, 8)
})

test('heartbeat ping terminates dead desktop peer that does not respond with pong', async t => {
  const relay = await startRelay({ pingIntervalMs: 30 })
  t.after(() => relay.close())

  const ws = await connectWs(relay.port)
  t.after(() => ws.terminate())
  // Pause client socket so it stops responding to server pings
  ws._socket.pause()

  // After ~2-3 ping intervals, server must terminate the dead peer and report 503 Offline
  let offline = false
  for (let i = 0; i < 15; i += 1) {
    await new Promise(r => setTimeout(r, 25))
    const probe = await httpReq(relay.port, { method: 'POST', path: '/mcp', body: '{}' })
    if (probe.status === 503) {
      offline = true
      break
    }
  }
  a.equal(offline, true)
})
test('a partial upload cannot cross a desktop reconnection',{timeout:5000},async t=>{
 const relay=await startRelay({requestTimeoutMs:300})
 t.after(relay.close)
 const first=await connectWs(relay.port)
 const started=new Promise(resolve=>relay.server.once('request',resolve))
 const req=http.request({hostname:'127.0.0.1',port:relay.port,method:'POST',path:'/mcp',headers:{host:HOST,'content-length':2}})
 const status=new Promise((resolve,reject)=>{req.on('response',res=>{res.resume();resolve(res.statusCode)});req.on('error',reject)})
 req.write('{')
 await started
 await new Promise(resolve=>{first.once('close',resolve);first.close()})
 const next=await connectWs(relay.port)
 let received=false
 next.on('message',()=>{received=true})
 req.end('}')
 a.equal(await status,503)
 a.equal(received,false)
})
