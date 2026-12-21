'use strict'

const { z } = require('zod')
const { parseConfig } = require('./upstreams.cjs')

const OFFICIAL_META_KEY = 'io.modelcontextprotocol.registry/official'
const SERVER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/
const VERSION_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/
const REGISTRY_TYPE_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/
const CONTROL_AND_BIDI_RE = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
const HTML_TAG_RE = /<[^>]*>/g
const TEMPLATE_VAR_RE = /[{}]|%7[bd]/i

const MAX_NAME_LEN = 256
const MAX_PUBLISHER_LEN = 256
const MAX_TITLE_LEN = 256
const MAX_DESC_LEN = 1024
const MAX_VERSION_LEN = 128
const MAX_LABEL_LEN = 512
const MAX_REASON_LEN = 512
const MAX_URL_LEN = 2048
const MAX_OPTIONS = 16

const optionSchema = z.strictObject({
  transport: z.enum(['https', 'stdio', 'other']),
  status: z.enum(['compatible', 'needs_setup', 'unsupported']),
  label: z.string().min(1).max(MAX_LABEL_LEN),
  reason: z.string().min(1).max(MAX_REASON_LEN),
  url: z.string().max(MAX_URL_LEN),
})

const entrySchema = z.strictObject({
  name: z.string().min(1).max(MAX_NAME_LEN),
  title: z.string().min(1).max(MAX_TITLE_LEN),
  description: z.string().min(1).max(MAX_DESC_LEN),
  version: z.string().min(1).max(MAX_VERSION_LEN),
  publisher: z.string().min(1).max(MAX_PUBLISHER_LEN),
  repository: z.string().max(MAX_URL_LEN),
  options: z.array(optionSchema).max(MAX_OPTIONS),
})

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function sanitizeText(raw, maxLen) {
  if (typeof raw !== 'string') return ''
  const cleaned = raw.slice(0, maxLen * 4)
    .replace(CONTROL_AND_BIDI_RE, '')
    .replace(HTML_TAG_RE, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned
}

function validatePublicHttpsUrl(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_URL_LEN || trimmed.search(CONTROL_AND_BIDI_RE) !== -1 || TEMPLATE_VAR_RE.test(trimmed)) {
    return ''
  }
  const parsed = parseConfig({ id: 'registry_probe', type: 'https', url: trimmed })
  return parsed && parsed.url.length <= MAX_URL_LEN ? parsed.url : ''
}

function normalizeRemoteOption(remote) {
  if (!isPlainObject(remote) || typeof remote.type !== 'string') return null
  const type = remote.type.trim().toLowerCase()

  if (type === 'streamable-http') {
    const safeUrl = validatePublicHttpsUrl(remote.url)
    if (!safeUrl) {
      return {
        transport: 'https',
        status: 'unsupported',
        label: 'Remote HTTPS',
        reason: 'Endpoint URL is not a supported public HTTPS address.',
        url: '',
      }
    }
    const headers = remote.headers
    if (headers !== undefined && (!Array.isArray(headers) || headers.length > 1 ||
        (headers.length && (headers[0]?.name?.toLowerCase?.() !== 'authorization' ||
        (headers[0].value && !/^Bearer /i.test(headers[0].value)))))) {
      return {transport:'https', status:'unsupported', label:'Remote HTTPS',
        reason:'PC Use only supports a single bearer token for authentication.', url:''}
    }
    const hasHeaders = Array.isArray(remote.headers) && remote.headers.length > 0
    if (hasHeaders) {
      return {
        transport: 'https',
        status: 'needs_setup',
        label: 'Remote HTTPS',
        reason: 'Review authentication and supply your own bearer token if required.',
        url: safeUrl,
      }
    }
    return {
      transport: 'https',
      status: 'compatible',
      label: 'Remote HTTPS',
      reason: 'Compatible public HTTPS Streamable HTTP endpoint.',
      url: safeUrl,
    }
  }

  if (type === 'sse') {
    return {
      transport: 'other',
      status: 'unsupported',
      label: 'Remote SSE',
      reason: 'Legacy SSE transport is not supported.',
      url: '',
    }
  }

  return {
    transport: 'other',
    status: 'unsupported',
    label: 'Remote transport',
    reason: 'Unsupported remote transport type.',
    url: '',
  }
}

function normalizePackageOption(pkg) {
  if (!isPlainObject(pkg) || !isPlainObject(pkg.transport) || typeof pkg.transport.type !== 'string') {
    return null
  }
  const transportType = pkg.transport.type.trim().toLowerCase()
  const rawReg = typeof pkg.registryType === 'string' ? pkg.registryType.trim().toLowerCase() : ''
  const regTag = REGISTRY_TYPE_RE.test(rawReg) ? rawReg : 'package'

  const id = pkg.identifier
  const showId = typeof id === 'string' && id.length <= 200 && /^@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/i.test(id) && !id.includes('..')
  const version = typeof pkg.version === 'string' && VERSION_RE.test(pkg.version) ? '@' + pkg.version : ''
  const detail = showId ? regTag + ' · ' + id + version : regTag

  if (transportType === 'stdio') {
    return {
      transport: 'stdio',
      status: 'needs_setup',
      label: sanitizeText(`Local stdio (${detail})`, MAX_LABEL_LEN),
      reason: sanitizeText('Requires manual local installation and execution review before connecting.', MAX_REASON_LEN),
      url: '',
    }
  }

  if (transportType === 'streamable-http') {
    if (!validatePublicHttpsUrl(pkg.transport.url)) {
      return {transport:'other', status:'unsupported', label:'Local HTTP package (' + detail + ')',
        reason:'Local HTTP cannot connect directly. A supported public HTTPS endpoint is required.', url:''}
    }
    return {
      transport: 'https',
      status: 'needs_setup',
      label: sanitizeText(`Local package (${detail})`, MAX_LABEL_LEN),
      reason: sanitizeText('Requires manual local installation, configuration, and execution review.', MAX_REASON_LEN),
      url: '',
    }
  }

  return {
    transport: 'other',
    status: 'unsupported',
    label: sanitizeText(`Local package (${detail})`, MAX_LABEL_LEN),
    reason: sanitizeText('Unsupported package transport. Review manually.', MAX_REASON_LEN),
    url: '',
  }
}

function normalizeEntry(row) {
  if (!isPlainObject(row) || !isPlainObject(row.server) || !isPlainObject(row._meta)) {
    return null
  }
  const official = row._meta[OFFICIAL_META_KEY]
  if (!isPlainObject(official) || official.status !== 'active' || official.isLatest !== true) {
    return null
  }

  const srv = row.server
  if (typeof srv.name !== 'string' || srv.name.length > MAX_NAME_LEN || !SERVER_NAME_RE.test(srv.name)) {
    return null
  }
  if (typeof srv.version !== 'string' || srv.version.length > MAX_VERSION_LEN || !VERSION_RE.test(srv.version)) {
    return null
  }

  const slashIdx = srv.name.indexOf('/')
  const publisher = srv.name.slice(0, slashIdx)
  const shortName = srv.name.slice(slashIdx + 1)

  const title = sanitizeText(srv.title, MAX_TITLE_LEN) || sanitizeText(shortName, MAX_TITLE_LEN)
  const description = sanitizeText(srv.description, MAX_DESC_LEN)
  if (!title || !description) {
    return null
  }

  const repository = isPlainObject(srv.repository)
    ? validatePublicHttpsUrl(srv.repository.url)
    : ''

  const options = []
  const seen = new Set()
  const pushOption = opt => {
    if (!opt || options.length >= MAX_OPTIONS) return
    const key = `${opt.transport}|${opt.status}|${opt.label}|${opt.url}`
    if (seen.has(key)) return
    seen.add(key)
    options.push({
      transport: opt.transport,
      status: opt.status,
      label: sanitizeText(opt.label, MAX_LABEL_LEN),
      reason: sanitizeText(opt.reason, MAX_REASON_LEN),
      url: opt.url,
    })
  }

  if (Array.isArray(srv.remotes)) {
    for (const remote of srv.remotes.slice(0, 32)) {
      if (options.length >= MAX_OPTIONS) break
      pushOption(normalizeRemoteOption(remote))
    }
  }

  if (Array.isArray(srv.packages)) {
    for (const pkg of srv.packages.slice(0, 32)) {
      if (options.length >= MAX_OPTIONS) break
      pushOption(normalizePackageOption(pkg))
    }
  }

  const candidate = {
    name: srv.name,
    title,
    description,
    version: srv.version,
    publisher,
    repository,
    options,
  }
  const validated = entrySchema.safeParse(candidate)
  return validated.success ? validated.data : null
}

module.exports = { normalizeEntry, entrySchema }
