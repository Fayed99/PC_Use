'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const crypto = require('node:crypto')
const http = require('node:http')
const express = require('express')

const { WorkflowHooks } = require('../src/automation/workflow-hooks.cjs')

function sign(key, secret, time, nonce) {
  return crypto
    .createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(`${key}.${time}.${nonce}`, 'utf8')
    .digest('hex')
}

async function startServer(hooks, fire) {
  const app = express()
  hooks.mount(app, fire)
  const server = http.createServer(app)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

async function postHook(baseUrl, key, headers = {}, body = undefined) {
  const res = await fetch(`${baseUrl}/workflow-hook/${key}`, {
    method: 'POST',
    headers,
    body,
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, text, json }
}

test('issue validates UUID, returns 32-byte base64url secret, replaces previous, and clear revokes', () => {
  const hooks = new WorkflowHooks()
  a.throws(() => hooks.issue('not-a-uuid'))

  const key = crypto.randomUUID()
  const first = hooks.issue(key)
  a.equal(typeof first.secret, 'string')
  a.equal(Buffer.from(first.secret, 'base64url').length, 32)

  const second = hooks.issue(key)
  a.notEqual(second.secret, first.secret)
  a.equal(Buffer.from(second.secret, 'base64url').length, 32)

  hooks.clear(key)
  hooks.clear()
})

test('accepts valid signed empty-body POST with 202 and calls fire(key) once', async t => {
  const hooks = new WorkflowHooks()
  const fired = []
  const srv = await startServer(hooks, async key => { fired.push(key) })
  t.after(() => srv.close())

  const key = crypto.randomUUID()
  const { secret } = hooks.issue(key)
  const time = String(Math.floor(Date.now() / 1000))
  const nonce = crypto.randomUUID()
  const sig = sign(key, secret, time, nonce)

  const res = await postHook(srv.baseUrl, key, {
    'X-PC-Time': time,
    'X-PC-Nonce': nonce,
    'X-PC-Signature': sig,
  })
  a.equal(res.status, 202)
  a.deepEqual(fired, [key])
})

test('rejects replay, non-empty body, stale timestamps, wrong signatures, replaced/cleared secrets without leaking details', async t => {
  let nowMs = 1_700_000_000_000
  const hooks = new WorkflowHooks({ now: () => nowMs })
  const fired = []
  const srv = await startServer(hooks, async key => { fired.push(key) })
  t.after(() => srv.close())

  const key = crypto.randomUUID()
  const { secret: s1 } = hooks.issue(key)
  const nowSec = Math.floor(nowMs / 1000)

  const signedHeaders = (secret, time = String(nowSec), nonce = crypto.randomUUID()) => ({
    'X-PC-Time': time,
    'X-PC-Nonce': nonce,
    'X-PC-Signature': sign(key, secret, time, nonce),
  })

  // 1. Valid request succeeds, exact replay is rejected
  const h1 = signedHeaders(s1)
  const ok1 = await postHook(srv.baseUrl, key, h1)
  a.equal(ok1.status, 202)
  const replay = await postHook(srv.baseUrl, key, h1)
  a.equal(replay.status, 403)
  a.deepEqual(replay.json, { error: 'Rejected' })

  // 2. Non-empty body rejected even with valid signature
  const withBody = await postHook(srv.baseUrl, key, signedHeaders(s1), '{"x":1}')
  a.equal(withBody.status, 403)
  a.deepEqual(withBody.json, { error: 'Rejected' })

  // 3. Stale (>60s old) and future (>60s ahead) timestamps rejected
  const oldRes = await postHook(srv.baseUrl, key, signedHeaders(s1, String(nowSec - 61)))
  const futRes = await postHook(srv.baseUrl, key, signedHeaders(s1, String(nowSec + 61)))
  a.equal(oldRes.status, 403)
  a.equal(futRes.status, 403)
  a.deepEqual(oldRes.json, { error: 'Rejected' })

  // 4. Invalid nonce, invalid key, wrong signature
  const badNonce = await postHook(srv.baseUrl, key, signedHeaders(s1, String(nowSec), 'not-a-uuid'))
  const badKey = await postHook(srv.baseUrl, 'not-a-uuid', signedHeaders(s1))
  const badSig = await postHook(srv.baseUrl, key, { ...signedHeaders(s1), 'X-PC-Signature': '0'.repeat(64) })
  for (const r of [badNonce, badKey, badSig]) {
    a.equal(r.status, 403)
    a.deepEqual(r.json, { error: 'Rejected' })
  }

  // 5. Re-issuing replaces previous secret
  const { secret: s2 } = hooks.issue(key)
  const oldSecRes = await postHook(srv.baseUrl, key, signedHeaders(s1))
  a.equal(oldSecRes.status, 403)
  const newSecRes = await postHook(srv.baseUrl, key, signedHeaders(s2))
  a.equal(newSecRes.status, 202)

  // 6. clear(key) and clear() revoke access
  hooks.clear(key)
  const afterClear = await postHook(srv.baseUrl, key, signedHeaders(s2))
  a.equal(afterClear.status, 403)

  const k2 = crypto.randomUUID()
  const { secret: s3 } = hooks.issue(k2)
  hooks.clear()
  const afterClearAll = await postHook(srv.baseUrl, k2, {
    'X-PC-Time': String(nowSec),
    'X-PC-Nonce': crypto.randomUUID(),
    'X-PC-Signature': sign(k2, s3, String(nowSec), crypto.randomUUID()),
  })
  a.equal(afterClearAll.status, 403)

  a.deepEqual(fired, [key, key])
})

test('enforces rate limits and hides fire() internal errors', async t => {
  const hooks = new WorkflowHooks({ maxPerKey: 2, windowMs: 60_000 })
  let shouldThrow = false
  const fired = []
  const srv = await startServer(hooks, async key => {
    if (shouldThrow) throw Error('secret internal database error')
    fired.push(key)
  })
  t.after(() => srv.close())

  const key = crypto.randomUUID()
  const { secret } = hooks.issue(key)
  const makeReq = () => {
    const time = String(Math.floor(Date.now() / 1000))
    const nonce = crypto.randomUUID()
    return postHook(srv.baseUrl, key, {
      'X-PC-Time': time,
      'X-PC-Nonce': nonce,
      'X-PC-Signature': sign(key, secret, time, nonce),
    })
  }

  a.equal((await makeReq()).status, 202)
  shouldThrow = true
  const errRes = await makeReq()
  a.notEqual(errRes.status, 202)
  a.ok(!errRes.text.includes('database'))
  a.deepEqual(errRes.json, { error: 'Rejected' })

  // 3rd request within window hits rate limit
  shouldThrow = false
  const limited = await makeReq()
  a.equal(limited.status, 429)
  a.deepEqual(limited.json, { error: 'Rejected' })
  a.equal(fired.length, 1)
})
