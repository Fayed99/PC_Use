'use strict'

const MAX_ENTRIES_LIMIT = 512
const DEFAULT_TTL_MS = 5 * 60 * 1000

function extractKey(request, filePath) {
  if (!request || typeof request !== 'object') return null
  const id = request.id
  const channel = request.channel
  const workspace = request.args && request.args.workspace
  const identity = request.w && request.w.identity
  if (
    typeof id !== 'string' || !id ||
    typeof channel !== 'string' || !channel ||
    typeof workspace !== 'string' || !workspace ||
    typeof identity !== 'string' || !identity ||
    typeof filePath !== 'string' || !filePath
  ) {
    return null
  }
  return {
    key: JSON.stringify([id, channel, workspace, identity, filePath]),
    id,
    channel,
    workspace
  }
}

class SearchCache {
  constructor(options = {}) {
    const rawMax = options.maxEntries === undefined ? MAX_ENTRIES_LIMIT : Math.floor(Number(options.maxEntries))
    this._maxEntries = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(rawMax, MAX_ENTRIES_LIMIT) : MAX_ENTRIES_LIMIT
    const rawTtl = options.ttlMs === undefined ? DEFAULT_TTL_MS : Number(options.ttlMs)
    this._ttlMs = Number.isFinite(rawTtl) && rawTtl > 0 ? rawTtl : DEFAULT_TTL_MS
    this._now = typeof options.now === 'function' ? options.now : Date.now
    this._entries = new Map()
  }

  _prune(currentNow = this._now()) {
    let removed = 0
    for (const [key, entry] of this._entries) {
      if (currentNow >= entry.expiresAt) {
        this._entries.delete(key)
        removed++
      }
    }
    return removed
  }

  sweep() {
    return this._prune()
  }

  get size() {
    this._prune()
    return this._entries.size
  }

  get(request, filePath) {
    const meta = extractKey(request, filePath)
    if (!meta) return undefined
    const entry = this._entries.get(meta.key)
    if (!entry) return undefined
    if (this._now() >= entry.expiresAt) {
      this._entries.delete(meta.key)
      return undefined
    }
    this._entries.delete(meta.key)
    this._entries.set(meta.key, entry)
    return {
      version: entry.version,
      prepared: entry.prepared,
      truncated: entry.truncated
    }
  }

  set(request, filePath, value) {
    const meta = extractKey(request, filePath)
    if (!meta || !value || typeof value !== 'object') return false
    if (typeof value.version !== 'string' || !value.version) return false

    const currentNow = this._now()
    this._entries.delete(meta.key)
    if (this._entries.size >= this._maxEntries) {
      this._prune(currentNow)
    }
    while (this._entries.size >= this._maxEntries) {
      const oldest = this._entries.keys().next().value
      this._entries.delete(oldest)
    }

    this._entries.set(meta.key, {
      id: meta.id,
      channel: meta.channel,
      workspace: meta.workspace,
      version: value.version,
      prepared: value.prepared,
      truncated: Boolean(value.truncated),
      expiresAt: currentNow + this._ttlMs
    })
    return true
  }

  clear(matches) {
    if (matches === undefined || matches === null) {
      this._entries.clear()
      return
    }
    if (typeof matches !== 'function') {
      throw new Error('Predicate must be a function.')
    }
    for (const [key, entry] of [...this._entries]) {
      if (matches({ id: entry.id, channel: entry.channel, workspace: entry.workspace })) {
        this._entries.delete(key)
      }
    }
  }
}

module.exports = { SearchCache }
