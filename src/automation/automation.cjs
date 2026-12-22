'use strict'
const {redact}=require('../core/credential-guard.cjs')
const crypto = require('node:crypto')

const EVENTS = new Set(['file_created', 'file_updated', 'file_moved'])
const MIN_DELAY_SECONDS = 1
const MAX_DELAY_SECONDS = 86400
const MIN_INTERVAL_SECONDS = 60
const MAX_INTERVAL_SECONDS = 86400
const MAX_COMMAND_LEN = 8192
const MAX_CWD_LEN = 4096
const MAX_ID_LEN = 128

const DEFAULT_MAX_PER_OWNER = 16
const DEFAULT_MAX_TOTAL = 128
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
const DEFAULT_MAX_RUNS = 100
const DEFAULT_EVENT_COOLDOWN_MS = 10000

function validateStr(val, name, maxLen, required = true) {
  if (val === undefined || val === null || val === '') {
    if (!required) return ''
    throw new Error(`Provide a valid ${name}.`)
  }
  if (typeof val !== 'string' || !val.trim() || val.length > maxLen) {
    throw new Error(`Provide a valid ${name} up to ${maxLen} characters.`)
  }
  return val
}

function validateScope(scope, { requireWorkspace = true } = {}) {
  if (!scope || typeof scope !== 'object') {
    throw new Error('Provide an automation scope.')
  }
  const id = validateStr(scope.id, 'owner id', MAX_ID_LEN, true)
  const channel = validateStr(scope.channel, 'channel', MAX_ID_LEN, false)
  const workspace = validateStr(scope.workspace, 'workspace', MAX_ID_LEN, requireWorkspace)
  return { id, channel, workspace }
}

function validateSeconds(val, name, min, max) {
  const n = Number(val)
  if (!Number.isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max} seconds.`)
  }
  return n
}

class Automations {
  constructor(options = {}) {
    if (!options || typeof options.request !== 'function') {
      throw new Error('Automations requires an async request(scope, command, cwd) function.')
    }
    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new Error('now must be a function.')
    }
    this._request = options.request
    this._now = options.now || Date.now
    this._maxPerOwner = Math.max(1, Number(options.maxPerOwner) || DEFAULT_MAX_PER_OWNER)
    this._maxTotal = Math.max(1, Number(options.maxTotal) || DEFAULT_MAX_TOTAL)
    this._ttlMs = Math.max(1000, Number(options.ttlMs) || DEFAULT_TTL_MS)
    this._maxRuns = Math.max(1, Number(options.maxRuns) || DEFAULT_MAX_RUNS)
    this._eventCooldownMs = options.eventCooldownMs !== undefined
      ? Math.max(0, Number(options.eventCooldownMs))
      : DEFAULT_EVENT_COOLDOWN_MS
    this._items = new Map()
  }

  _prune(currentNow = this._now()) {
    for (const [key, item] of this._items) {
      if (item.inFlight) continue
      if (currentNow >= item.expiresAt || item.runs >= item.maxRuns) {
        this._items.delete(key)
      }
    }
  }

  _ownerCount(id) {
    let count = 0
    for (const item of this._items.values()) {
      if (item.scope.id === id) count++
    }
    return count
  }

  _view(item) {
    const out = {
      key: item.key,
      id: item.scope.id,
      channel: item.scope.channel,
      workspace: item.scope.workspace,
      command: redact(item.command),
      cwd: redact(item.cwd),
      kind: item.kind,
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
      runs: item.runs,
      maxRuns: item.maxRuns,
      lastRunAt: item.lastRunAt,
      lastPending: item.lastPending
    }
    if (item.kind === 'delay') {
      out.delaySeconds = item.delaySeconds
      out.nextRunAt = item.nextRunAt
    } else if (item.kind === 'interval') {
      out.intervalSeconds = item.intervalSeconds
      out.nextRunAt = item.nextRunAt
    } else if (item.kind === 'event') {
      out.event = item.event
    }
    return out
  }

  add(scope, args) {
    const cleanScope = validateScope(scope, { requireWorkspace: true })
    if (!args || typeof args !== 'object') {
      throw new Error('Provide automation arguments.')
    }
    const command = validateStr(args.command, 'command', MAX_COMMAND_LEN, true)
    const cwd = args.cwd === undefined || args.cwd === null || args.cwd === ''
      ? '.'
      : validateStr(args.cwd, 'cwd', MAX_CWD_LEN, true)

    const hasDelay = args.delaySeconds !== undefined && args.delaySeconds !== null
    const hasInterval = args.intervalSeconds !== undefined && args.intervalSeconds !== null
    const hasEvent = args.event !== undefined && args.event !== null && args.event !== ''
    const triggerCount = Number(hasDelay) + Number(hasInterval) + Number(hasEvent)
    if (triggerCount !== 1) {
      throw new Error('Specify exactly one trigger: delaySeconds, intervalSeconds, or event.')
    }

    const currentNow = this._now()
    this._prune(currentNow)

    if (this._ownerCount(cleanScope.id) >= this._maxPerOwner) {
      throw new Error(`Maximum of ${this._maxPerOwner} active automations reached for this client.`)
    }
    if (this._items.size >= this._maxTotal) {
      throw new Error(`Maximum of ${this._maxTotal} total active automations reached.`)
    }

    const key = crypto.randomUUID()
    const item = {
      key,
      scope: cleanScope,
      command,
      cwd,
      kind: '',
      delaySeconds: undefined,
      intervalSeconds: undefined,
      event: undefined,
      createdAt: currentNow,
      expiresAt: currentNow + this._ttlMs,
      nextRunAt: null,
      runs: 0,
      maxRuns: this._maxRuns,
      lastRunAt: null,
      lastPending: null,
      inFlight: false
    }

    if (hasDelay) {
      const delaySeconds = validateSeconds(args.delaySeconds, 'delaySeconds', MIN_DELAY_SECONDS, MAX_DELAY_SECONDS)
      item.kind = 'delay'
      item.delaySeconds = delaySeconds
      item.nextRunAt = currentNow + delaySeconds * 1000
      item.maxRuns = 1
      item.expiresAt = Math.max(item.expiresAt, item.nextRunAt + 60000)
    } else if (hasInterval) {
      const intervalSeconds = validateSeconds(args.intervalSeconds, 'intervalSeconds', MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS)
      item.kind = 'interval'
      item.intervalSeconds = intervalSeconds
      item.nextRunAt = currentNow + intervalSeconds * 1000
    } else {
      if (typeof args.event !== 'string' || !EVENTS.has(args.event)) {
        throw new Error('Event must be one of: file_created, file_updated, file_moved.')
      }
      item.kind = 'event'
      item.event = args.event
    }

    this._items.set(key, item)
    return this._view(item)
  }

  list(scope) {
    const cleanScope = validateScope(scope, { requireWorkspace: false })
    this._prune()
    const out = []
    for (const item of this._items.values()) {
      if (item.scope.id !== cleanScope.id) continue
      if (cleanScope.workspace && item.scope.workspace !== cleanScope.workspace) continue
      if (cleanScope.channel && item.scope.channel !== cleanScope.channel) continue
      out.push(this._view(item))
    }
    out.sort((a, b) => a.createdAt - b.createdAt)
    return out
  }

  cancel(scope, key) {
    const cleanScope = validateScope(scope, { requireWorkspace: false })
    const validKey = validateStr(key, 'automation key', MAX_ID_LEN, true)
    this._prune()
    const item = this._items.get(validKey)
    if (!item || item.scope.id !== cleanScope.id || (cleanScope.channel && item.scope.channel !== cleanScope.channel)) {
      throw new Error('Automation not found.')
    }
    if (cleanScope.workspace && item.scope.workspace !== cleanScope.workspace) {
      throw new Error('Automation not found.')
    }
    this._items.delete(validKey)
    return { cancelled: true, key: validKey }
  }

  clear(predicate) {
    if (predicate !== undefined && predicate !== null && typeof predicate !== 'function') {
      throw new Error('Predicate must be a function.')
    }
    let removed = 0
    for (const [key, item] of [...this._items]) {
      if (!predicate || predicate({ ...item.scope })) {
        this._items.delete(key)
        removed++
      }
    }
    return removed
  }

  async _fire(item, currentNow) {
    item.inFlight = true
    item.lastRunAt = currentNow
    if (item.kind === 'delay') {
      // One-shot: remove immediately before awaiting to prevent duplicate fires.
      this._items.delete(item.key)
    } else if (item.kind === 'interval') {
      // Anchor next run to currentNow so missed intervals never cause a catch-up flood.
      item.nextRunAt = currentNow + item.intervalSeconds * 1000
    }

    const scopeCopy = { ...item.scope }
    try {
      const res = await this._request(scopeCopy, item.command, item.cwd)
      item.runs++
      item.lastPending = res && res.pending !== undefined ? res.pending : null
      if (item.runs >= item.maxRuns || currentNow >= item.expiresAt) {
        this._items.delete(item.key)
      }
      return {
        key: item.key,
        id: scopeCopy.id,
        channel: scopeCopy.channel,
        workspace: scopeCopy.workspace,
        command: redact(item.command),
        cwd: redact(item.cwd),
        pending: item.lastPending
      }
    } catch (err) {
      return {
        key: item.key,
        id: scopeCopy.id,
        channel: scopeCopy.channel,
        workspace: scopeCopy.workspace,
        command: redact(item.command),
        cwd: redact(item.cwd),
        pending: null,
        error: err && err.message ? redact(err.message) : 'Request failed'
      }
    } finally {
      item.inFlight = false
    }
  }

  async tick() {
    const currentNow = this._now()
    this._prune(currentNow)

    const due = []
    for (const item of [...this._items.values()]) {
      if (item.inFlight) continue
      if (item.kind !== 'delay' && item.kind !== 'interval') continue
      if (item.nextRunAt <= currentNow) due.push(item)
    }

    const results = await Promise.all(due.map(item => this._fire(item, currentNow)))
    return results
  }

  async emit(scope, event) {
    const cleanScope = validateScope(scope, { requireWorkspace: true })
    if (typeof event !== 'string' || !EVENTS.has(event)) {
      throw new Error('Event must be one of: file_created, file_updated, file_moved.')
    }
    const currentNow = this._now()
    this._prune(currentNow)

    const matched = []
    for (const item of [...this._items.values()]) {
      if (item.inFlight) continue
      if (item.kind !== 'event' || item.event !== event) continue
      if (item.scope.id !== cleanScope.id) continue
      if (item.scope.workspace !== cleanScope.workspace) continue
      if (cleanScope.channel && item.scope.channel && item.scope.channel !== cleanScope.channel) continue
      if (item.lastRunAt !== null && (currentNow - item.lastRunAt) < this._eventCooldownMs) continue
      matched.push(item)
    }

    const results = await Promise.all(matched.map(item => this._fire(item, currentNow)))
    return results
  }
}

module.exports = { Automations }
