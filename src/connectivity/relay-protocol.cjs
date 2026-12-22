'use strict'

const MAX_FRAME = 12 * 1024 * 1024
const MAX_BODY_BYTES = 8 * 1024 * 1024
const MAX_BASE64_CHARS = Math.ceil(MAX_BODY_BYTES / 3) * 4
const MAX_PATH_LEN = 4096
const MAX_HEADERS = 64
const MAX_HEADER_NAME_LEN = 64
const MAX_HEADER_VAL_LEN = 4096

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEADER_NAME_RE = /^[a-z0-9-]+$/
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/
const WORKFLOW_HOOK_RE = /^\/workflow-hook\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const EXACT_ROUTES = new Map([
 ['/mcp', new Set(['POST', 'GET', 'DELETE', 'OPTIONS'])],
 ['/.well-known/oauth-protected-resource', new Set(['GET', 'OPTIONS'])],
 ['/.well-known/oauth-protected-resource/mcp', new Set(['GET', 'OPTIONS'])],
 ['/.well-known/oauth-authorization-server', new Set(['GET', 'OPTIONS'])],
 ['/authorize', new Set(['GET', 'OPTIONS'])],
 ['/register', new Set(['POST', 'OPTIONS'])],
 ['/token', new Set(['POST', 'OPTIONS'])],
 ['/revoke', new Set(['POST', 'OPTIONS'])],
 ['/pair', new Set(['POST'])],
 ['/icon.png', new Set(['GET'])],
 ['/favicon.ico', new Set(['GET'])],
 ['/apple-touch-icon.png', new Set(['GET'])]
])

const REQUEST_HEADER_ALLOWLIST = new Set([
 'accept',
 'authorization',
 'content-type',
 'origin',
 'access-control-request-method',
 'access-control-request-headers',
 'mcp-protocol-version',
 'mcp-session-id',
 'last-event-id',
 'x-pc-time',
 'x-pc-nonce',
 'x-pc-signature'
])

const RESPONSE_HEADER_ALLOWLIST = new Set([
 'content-type',
 'cache-control',
 'allow',
 'location',
 'www-authenticate',
 'x-content-type-options',
 'content-security-policy',
 'referrer-policy',
 'x-pc-use-instance',
 'mcp-session-id',
 'mcp-protocol-version',
 'retry-after',
 'access-control-allow-origin',
 'access-control-allow-methods',
 'access-control-allow-headers',
 'access-control-expose-headers',
 'access-control-max-age',
 'vary'
])

function isPlainObject(v) {
 return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function assertExactKeys(obj, expected, label) {
 if (!isPlainObject(obj)) throw new Error(`${label} must be a JSON object.`)
 const keys = Object.keys(obj)
 if (keys.length !== expected.length || !expected.every(k => Object.hasOwn(obj, k))) {
  throw new Error(`${label} has invalid or unexpected fields.`)
 }
}

function allowedRoute(method, rawPath) {
 if (typeof method !== 'string' || !method || typeof rawPath !== 'string' || !rawPath) return false
 if (rawPath.length > MAX_PATH_LEN) return false
 if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return false
 if (/[\x00-\x20\x7f\\#]/.test(rawPath)) return false

 const qIndex = rawPath.indexOf('?')
 const pathname = qIndex === -1 ? rawPath : rawPath.slice(0, qIndex)
 const hasQuery = qIndex !== -1

 // Reject path traversal and encoded dot/slash/backslash tricks in pathname.
 if (/%2e|%2f|%5c/i.test(pathname)) return false
 const segments = pathname.slice(1).split('/')
 for (const seg of segments) {
  if (!seg || seg === '.' || seg === '..') return false
 }

 const allowedMethods = EXACT_ROUTES.get(pathname)
 if (allowedMethods) {
  if (hasQuery && pathname !== '/authorize') return false
  return allowedMethods.has(method)
 }

 if (WORKFLOW_HOOK_RE.test(pathname)) {
  return !hasQuery && method === 'POST'
 }

 return false
}

function sanitizeHeaders(raw, allowlist) {
 if (!isPlainObject(raw)) throw new Error('Headers must be a lowercase object.')
 const entries = Object.entries(raw)
 if (entries.length > MAX_HEADERS) throw new Error('Too many headers.')
 const out = {}
 for (const [name, value] of entries) {
  if (
   typeof name !== 'string' ||
   !name ||
   name.length > MAX_HEADER_NAME_LEN ||
   name !== name.toLowerCase() ||
   !HEADER_NAME_RE.test(name)
  ) {
   throw new Error(`Malformed header name "${name}".`)
  }
  if (typeof value !== 'string' || value.length > MAX_HEADER_VAL_LEN || /[^\t\x20-\x7e\x80-\xff]/.test(value)) {
   throw new Error(`Malformed header value for "${name}".`)
  }
  if (allowlist.has(name)) {
   out[name] = value
  }
 }
 return out
}

function validateStrictBase64(body) {
 if (typeof body !== 'string') throw new Error('Body must be a base64 string.')
 if (body === '') return ''
 if (body.length > MAX_BASE64_CHARS) throw new Error('Body exceeds 8 MiB limit.')
 if (body.length % 4 !== 0 || !BASE64_RE.test(body)) {
  throw new Error('Body must be valid strict base64.')
 }
 const buf = Buffer.from(body, 'base64')
 if (buf.length > MAX_BODY_BYTES) throw new Error('Body exceeds 8 MiB limit.')
 if (buf.toString('base64') !== body) {
  throw new Error('Body must be canonical strict base64.')
 }
 return body
}

function parseRequest(obj) {
 assertExactKeys(obj, ['id', 'method', 'path', 'headers', 'body'], 'Request')
 if (typeof obj.id !== 'string' || !UUID_RE.test(obj.id)) {
  throw new Error('Request id must be a UUID.')
 }
 if (typeof obj.method !== 'string' || !/^[A-Z]{3,10}$/.test(obj.method)) {
  throw new Error('Invalid request method.')
 }
 if (!allowedRoute(obj.method, obj.path)) {
  throw new Error('Disallowed relay route.')
 }
 const headers = sanitizeHeaders(obj.headers, REQUEST_HEADER_ALLOWLIST)
 const body = validateStrictBase64(obj.body)
 return {
  id: obj.id,
  method: obj.method,
  path: obj.path,
  headers,
  body
 }
}

function parseResponse(obj) {
 assertExactKeys(obj, ['id', 'status', 'headers', 'body'], 'Response')
 if (typeof obj.id !== 'string' || !UUID_RE.test(obj.id)) {
  throw new Error('Response id must be a UUID.')
 }
 if (!Number.isInteger(obj.status) || obj.status < 200 || obj.status > 599) {
  throw new Error('Response status must be an integer between 200 and 599.')
 }
 const headers = sanitizeHeaders(obj.headers, RESPONSE_HEADER_ALLOWLIST)
 const body = validateStrictBase64(obj.body)
 return {
  id: obj.id,
  status: obj.status,
  headers,
  body
 }
}

module.exports = { parseRequest, parseResponse, allowedRoute, MAX_FRAME }
