'use strict'

const fs = require('node:fs')
const { redact } = require('./credential-guard.cjs')

const MAX_EVENTS = 1000
const MAX_FIELD_LEN = 128
const MAX_DETAIL_LEN = 200
const MAX_PLUGIN_FIELD_LEN = 64
const MAX_PATH_LEN = 4096

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CONTROL_AND_BIDI_RE = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
const REMOTE_OR_DEVICE_RE = /^(?:\\\\|\/\/)/

function cleanString(value, maxLen) {
  if (typeof value !== 'string') return undefined
  const redactedFull = redact(value)
  if (redactedFull === '[REDACTED]') return '[REDACTED]'
  const cleaned = redactedFull
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return undefined
  const bounded = cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned
  return redact(bounded)
}

function sanitizeEvent(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  const out = {}

  if (typeof entry.time === 'number' && Number.isFinite(entry.time)) {
    out.time = Math.trunc(entry.time)
  }
  if (typeof entry.eventId === 'string' && UUID_RE.test(entry.eventId)) {
    out.eventId = entry.eventId
  }
  if (typeof entry.requestId === 'string' && UUID_RE.test(entry.requestId)) {
    out.requestId = entry.requestId
  }

  for (const key of ['client', 'workspace', 'op', 'outcome']) {
    const val = cleanString(entry[key], MAX_FIELD_LEN)
    if (val !== undefined) out[key] = val
  }

  const inputDetail = cleanString(entry.inputDetail, MAX_DETAIL_LEN)
  if (inputDetail !== undefined) {
    out.inputDetail = inputDetail
  }

  if (entry.plugin && typeof entry.plugin === 'object' && !Array.isArray(entry.plugin)) {
    const pid = cleanString(entry.plugin.id, MAX_PLUGIN_FIELD_LEN)
    const ptool = cleanString(entry.plugin.tool, MAX_PLUGIN_FIELD_LEN)
    if (pid !== undefined || ptool !== undefined) {
      const plugin = {}
      if (pid !== undefined) plugin.id = pid
      if (ptool !== undefined) plugin.tool = ptool
      out.plugin = plugin
    }
  }

  return Object.keys(out).length > 0 ? out : null
}

function auditReport(log) {
  if (log !== undefined && log !== null && !Array.isArray(log)) {
    throw Error('Audit log must be an array.')
  }
  const source = Array.isArray(log) ? log.slice(0, MAX_EVENTS) : []
  const events = []
  for (const item of source) {
    const clean = sanitizeEvent(item)
    if (clean) events.push(clean)
  }
  return JSON.stringify({
    version: 1,
    exportedAt: new Date().toISOString(),
    events,
  })
}

async function writeAudit(file, log) {
  if (typeof file !== 'string' || !file || file.length > MAX_PATH_LEN || /[\x00-\x1f\x7f]/.test(file) || REMOTE_OR_DEVICE_RE.test(file)) {
    throw Error('Invalid audit export path.')
  }

  const content = auditReport(log)
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0)

  let fh
  try {
    fh = await fs.promises.open(file, flags, 0o600)
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      throw Error('Export file already exists and will not be overwritten.')
    }
    throw Error('Could not create audit export file.')
  }

  try {
    const stat = await fh.stat()
    if (!stat.isFile()) {
      throw Error('Audit export target must be a regular file.')
    }
    await fh.writeFile(content, 'utf8')
  } finally {
    await fh.close().catch(() => {})
  }
}

module.exports = { auditReport, writeAudit }
