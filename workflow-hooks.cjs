'use strict'

const crypto = require('node:crypto')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TIME_RE = /^\d{1,12}$/
const HEX64_RE = /^[0-9a-f]{64}$/i

const DEFAULT_SKEW_SEC = 60
const DEFAULT_WINDOW_MS = 60_000
const DEFAULT_MAX_PER_KEY = 10
const DEFAULT_MAX_GLOBAL = 60
const DEFAULT_MAX_NONCES = 4096
const DEFAULT_MAX_BUCKETS = 1024

class WorkflowHooks {
  constructor(options = {}) {
    this._secrets = new Map()
    this._nonces = new Map()
    this._buckets = new Map()
    this._globalBucket = { count: 0, resetAt: 0 }
    this._skewSec = options.skewSec ?? DEFAULT_SKEW_SEC
    this._windowMs = options.windowMs ?? DEFAULT_WINDOW_MS
    this._maxPerKey = options.maxPerKey ?? DEFAULT_MAX_PER_KEY
    this._maxGlobal = options.maxGlobal ?? DEFAULT_MAX_GLOBAL
    this._maxNonces = options.maxNonces ?? DEFAULT_MAX_NONCES
    this._maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS
    this._now = typeof options.now === 'function' ? options.now : Date.now
  }

  issue(key) {
    if (typeof key !== 'string' || !UUID_RE.test(key)) {
      throw Error('Invalid hook key.')
    }
    const secret = crypto.randomBytes(32).toString('base64url')
    this._secrets.set(key, secret)
    return { secret }
  }

  clear(key) {
    if (key === undefined) {
      this._secrets.clear()
      this._nonces.clear()
      this._buckets.clear()
      this._globalBucket = { count: 0, resetAt: 0 }
      return
    }
    this._secrets.delete(key)
    this._buckets.delete(key)
  }

  _consumeRateLimit(key, nowMs) {
    if (nowMs >= this._globalBucket.resetAt) {
      this._globalBucket = { count: 0, resetAt: nowMs + this._windowMs }
    }
    if (this._globalBucket.count >= this._maxGlobal) {
      return false
    }

    let bucket = this._buckets.get(key)
    if (!bucket || nowMs >= bucket.resetAt) {
      if (!bucket && this._buckets.size >= this._maxBuckets) {
        for (const [k, b] of this._buckets) {
          if (nowMs >= b.resetAt) this._buckets.delete(k)
        }
        if (this._buckets.size >= this._maxBuckets) {
          this._buckets.delete(this._buckets.keys().next().value)
        }
      }
      bucket = { count: 0, resetAt: nowMs + this._windowMs }
      this._buckets.set(key, bucket)
    }

    if (bucket.count >= this._maxPerKey) {
      return false
    }

    this._globalBucket.count += 1
    bucket.count += 1
    return true
  }

  _pruneNonces(nowMs) {
    for (const [k, exp] of this._nonces) {
      if (nowMs >= exp) this._nonces.delete(k)
    }
  }

  _checkAndRecordNonce(key, nonce, nowMs) {
    this._pruneNonces(nowMs)
    const id = `${key}:${nonce.toLowerCase()}`
    if (this._nonces.has(id)) return false
    if (this._nonces.size >= this._maxNonces) {
      return false
    }
    this._nonces.set(id, nowMs + (this._skewSec * 2 + 5) * 1000)
    return true
  }

  mount(app, fire) {
    if (!app || typeof app.post !== 'function') {
      throw Error('Express app is required.')
    }
    if (typeof fire !== 'function') {
      throw Error('Fire callback is required.')
    }

    const reject = (res, status = 403) => res.status(status).json({ error: 'Rejected' })

    app.post('/workflow-hook/:key', async (req, res) => {
      const nowMs = this._now()
      const key = typeof req.params?.key === 'string' ? req.params.key : ''

      if (!UUID_RE.test(key)) return reject(res, 403)
      if (!this._consumeRateLimit(key, nowMs)) return reject(res, 429)

      // This endpoint carries no data. Reject streamed bodies before waiting for bytes.
      if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) !== 0) {
        return reject(res, 403)
      }

      const secret = this._secrets.get(key)
      if (!secret) return reject(res, 403)

      const timeRaw = req.headers['x-pc-time']
      const nonceRaw = req.headers['x-pc-nonce']
      const sigRaw = req.headers['x-pc-signature']
      if (typeof timeRaw !== 'string' || typeof nonceRaw !== 'string' || typeof sigRaw !== 'string') {
        return reject(res, 403)
      }

      const time = timeRaw.trim()
      const nonce = nonceRaw.trim()
      const sig = sigRaw.trim()
      if (!TIME_RE.test(time) || !UUID_RE.test(nonce) || !HEX64_RE.test(sig)) {
        return reject(res, 403)
      }

      const ts = Number(time)
      const nowSec = Math.floor(nowMs / 1000)
      if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > this._skewSec) {
        return reject(res, 403)
      }

      const expected = crypto
        .createHmac('sha256', Buffer.from(secret, 'utf8'))
        .update([key, time, nonce].join('.'), 'utf8')
        .digest()
      const provided = Buffer.from(sig, 'hex')
      if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
        return reject(res, 403)
      }

      if (!this._checkAndRecordNonce(key, nonce, nowMs)) {
        return reject(res, 403)
      }

      try {
        await fire(key)
      } catch {
        return reject(res, 500)
      }

      return res.status(202).json({ accepted: true })
    })
  }
}

module.exports = { WorkflowHooks }
