'use strict'

const REGISTRY_ENDPOINT = 'https://registry.modelcontextprotocol.io/v0.1/servers'
const DEFAULT_TIMEOUT_MS = 12000
const MAX_BODY_BYTES = 2 * 1024 * 1024
const CONTROL_RE = /[\x00-\x1f\x7f]/

function buildRegistryUrl(search, cursor) {
 const url = new URL(REGISTRY_ENDPOINT)
 url.searchParams.set('version', 'latest')
 url.searchParams.set('limit', '30')

 if (search !== undefined && search !== null && search !== '') {
  if (typeof search !== 'string' || CONTROL_RE.test(search)) {
   throw new Error('Search query must be between 3 and 80 characters.')
  }
  const trimmed = search.trim()
  if (trimmed.length > 0) {
   if (trimmed.length < 3 || trimmed.length > 80) {
    throw new Error('Search query must be between 3 and 80 characters.')
   }
   url.searchParams.set('search', trimmed)
  }
 }

 if (cursor !== undefined && cursor !== null && cursor !== '') {
  if (typeof cursor !== 'string' || cursor.length > 1024 || CONTROL_RE.test(cursor)) {
   throw new Error('Invalid pagination cursor.')
  }
  url.searchParams.set('cursor', cursor)
 }

 return url
}

async function readBoundedText(res, maxBytes, signal) {
 const contentLength = res.headers?.get?.('content-length')
 if (contentLength !== null && contentLength !== undefined) {
  const declared = Number(contentLength)
  if (Number.isFinite(declared) && declared > maxBytes) {
   try { await res.body?.cancel?.() } catch {}
   throw new Error('Registry response exceeded size limit.')
  }
 }

 if (!res.body || typeof res.body.getReader !== 'function') {
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > maxBytes) {
   throw new Error('Registry response exceeded size limit.')
  }
  return buf.toString('utf8')
 }

 const reader = res.body.getReader()
 const chunks = []
 let total = 0
 try {
  for (;;) {
   if (signal?.aborted) {
    await reader.cancel().catch(() => {})
    throw new Error('Registry request timed out.')
   }
   const { done, value } = await reader.read()
   if (done) break
   if (!value) continue
   const chunk = value instanceof Uint8Array ? value : Buffer.from(value)
   total += chunk.byteLength
   if (total > maxBytes) {
    await reader.cancel().catch(() => {})
    throw new Error('Registry response exceeded size limit.')
   }
   chunks.push(chunk)
  }
 } finally {
  try { reader.releaseLock() } catch {}
 }

 return Buffer.concat(chunks, total).toString('utf8')
}

async function fetchPage({ search = '', cursor = '' } = {}, opts = {}) {
 const url = buildRegistryUrl(search, cursor)
 const fetchFn = typeof opts?.fetch === 'function' ? opts.fetch : globalThis.fetch
 if (typeof fetchFn !== 'function') {
  throw new Error('Fetch API is unavailable.')
 }

 const timeoutMs = typeof opts?.timeoutMs === 'number' && opts.timeoutMs > 0
  ? Math.min(opts.timeoutMs, DEFAULT_TIMEOUT_MS)
  : DEFAULT_TIMEOUT_MS

 const ac = new AbortController()
 let timedOut = false
 const timer = setTimeout(() => {
  timedOut = true
  ac.abort()
 }, timeoutMs)

 try {
  let res
  try {
   res = await fetchFn(url.href, {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    headers: { accept: 'application/json' },
    signal: ac.signal
   })
  } catch {
   if (timedOut) throw new Error('Registry request timed out.')
   throw new Error('Unable to reach the MCP registry.')
  }

  if (res.status === 429) {
   try { await res.body?.cancel?.() } catch {}
   throw new Error('Registry rate limit reached. Try again shortly.')
  }
  if (res.status >= 300 && res.status < 400) {
   try { await res.body?.cancel?.() } catch {}
   throw new Error('Registry redirect rejected.')
  }
  if (!res.ok) {
   try { await res.body?.cancel?.() } catch {}
   throw new Error('Registry request failed.')
  }

  const rawType = String(res.headers?.get?.('content-type') || '').toLowerCase()
  const mime = rawType.split(';')[0].trim()
  if (mime !== 'application/json' && !mime.endsWith('+json')) {
   try { await res.body?.cancel?.() } catch {}
   throw new Error('Registry returned an unsupported response type.')
  }

  let text
  try {
   text = await readBoundedText(res, MAX_BODY_BYTES, ac.signal)
  } catch (err) {
   if (timedOut) throw new Error('Registry request timed out.')
   if (err?.message === 'Registry response exceeded size limit.') throw err
   throw new Error('Registry response failed.')
  }

  let parsed
  try {
   parsed = JSON.parse(text)
  } catch {
   throw new Error('Registry returned invalid JSON.')
  }

  if (
   !parsed ||
   typeof parsed !== 'object' ||
   Array.isArray(parsed) ||
   !Array.isArray(parsed.servers) ||
   (parsed.metadata !== undefined && (parsed.metadata === null || typeof parsed.metadata !== 'object' || Array.isArray(parsed.metadata)))
  ) {
   throw new Error('Registry returned an invalid response payload.')
  }

  return {
   servers: parsed.servers,
   metadata: parsed.metadata ?? {}
  }
 } finally {
  clearTimeout(timer)
 }
}

module.exports = { fetchPage }
