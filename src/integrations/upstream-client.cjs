'use strict'
const path = require('node:path')
const { spawn } = require('node:child_process')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { ReadBuffer, serializeMessage } = require('@modelcontextprotocol/sdk/shared/stdio.js')
const { ListToolsResultSchema } = require('@modelcontextprotocol/sdk/types.js')

const inertJsonSchemaValidator = {
 getValidator() {
  return input => ({ valid: true, data: input, errorMessage: undefined })
 }
}

const MAX_TOOLS = 64
const MAX_LIST_PAGES = 8
const CONNECT_TIMEOUT_MS = 15000
const LIST_TIMEOUT_MS = 15000
const CALL_TIMEOUT_MS = 30000
const PING_TIMEOUT_MS = 10000

function combineSignals(signals, timeoutMs) {
 const list = signals.filter(Boolean)
 if (timeoutMs > 0) list.push(AbortSignal.timeout(timeoutMs))
 if (!list.length) return undefined
 return list.length === 1 ? list[0] : AbortSignal.any(list)
}

function isAbsoluteExecutable(cmd) {
 if (typeof cmd !== 'string' || !cmd || cmd.length > 4096 || /[\x00\r\n]/.test(cmd)) return false
 return path.isAbsolute(cmd) || /^[A-Za-z]:[\\/]/.test(cmd)
}

function buildMinimalStdioEnv(explicitEnv) {
 // Explicitly avoid SDK getDefaultEnvironment() so no host HOME or credentials leak.
 const env = {}
 const minimalKeys = process.platform === 'win32'
  ? ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT']
  : ['PATH']
 for (const k of minimalKeys) {
  if (typeof process.env[k] === 'string') env[k] = process.env[k]
 }
 if (explicitEnv !== undefined) {
  if (!explicitEnv || typeof explicitEnv !== 'object' || Array.isArray(explicitEnv)) {
   throw new Error('Upstream stdio env must be a plain object.')
  }
  const entries = Object.entries(explicitEnv)
  if (entries.length > 64) throw new Error('Upstream stdio env has too many variables.')
  for (const [k, v] of entries) {
   if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) {
    throw new Error(`Invalid upstream env variable name "${k}".`)
   }
   if (typeof v !== 'string' || v.length > 4096 || v.includes('\0')) {
    throw new Error(`Invalid upstream env value for "${k}".`)
   }
   env[k] = v
  }
 }
 return env
}

class IsolatedStdioTransport {
 constructor({ command, args, env }) {
  this._command = command
  this._args = args
  this._env = env
  this._process = null
  this._readBuffer = new ReadBuffer({maxBufferSize:1024*1024})
  this.onclose = undefined
  this.onerror = undefined
  this.onmessage = undefined
 }

 async start() {
  if (this._process) throw new Error('Stdio transport already started.')
  return new Promise((resolve, reject) => {
   let settled = false
   const child = spawn(this._command, this._args, {
    env: this._env,
    stdio: ['pipe', 'pipe', 'ignore'],
    shell: false,
    windowsHide: true
   })
   this._process = child
   child.on('error', err => {
    if (!settled) { settled = true; reject(err) }
    this.onerror?.(err)
   })
   child.on('spawn', () => {
    if (!settled) { settled = true; resolve() }
   })
   child.on('close', () => {
    this._process = null
    this.onclose?.()
   })
   child.stdin.on('error', err => this.onerror?.(err))
   child.stdout.on('data', chunk => {
    try {
     this._readBuffer.append(chunk)
     for (;;) {
      const msg = this._readBuffer.readMessage()
      if (msg === null) break
      this.onmessage?.(msg)
     }
    } catch (err) {
     this.onerror?.(err)
     void this.close()
    }
   })
   child.stdout.on('error', err => this.onerror?.(err))
  })
 }

 async send(message) {
  if (!this._process?.stdin?.writable) {
   throw new Error('Upstream stdio process is not connected.')
  }
  const line = serializeMessage(message)
  return new Promise((resolve, reject) => {
   this._process.stdin.write(line, err => err ? reject(err) : resolve())
  })
 }

 async close() {
  const child = this._process
  this._process = null
  this._readBuffer.clear()
  if (!child) return
  try { child.stdin.end() } catch {}
  try { child.kill('SIGTERM') } catch {}
  const timer = setTimeout(() => {
   try { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') } catch {}
  }, 500)
  timer.unref?.()
 }
}

function createHttpsTransport(config, baseSignal, deps) {
 if (typeof config.url !== 'string' || !config.url.trim()) {
  throw new Error('Upstream HTTPS config requires a url.')
 }
 let parsed
 try {
  parsed = new URL(config.url)
 } catch {
  throw new Error('Invalid upstream HTTPS url.')
 }
 if (parsed.protocol !== 'https:') {
  throw new Error('Upstream remote server must use https.')
 }
 if (parsed.username || parsed.password) {
  throw new Error('Upstream url must not contain embedded credentials.')
 }
 if (config.token !== undefined && (typeof config.token !== 'string' || /[\r\n\0]/.test(config.token))) {
  throw new Error('Invalid upstream bearer token.')
 }
 const exactUrl = parsed.href
 const token = config.token ? config.token.trim() : ''
 const resolveSafeFetch = () => {
  if (typeof deps?.safeFetch === 'function') return deps.safeFetch
  return require('./upstream-http.cjs').safeFetch
 }

 const customFetch = async (reqUrl, init = {}) => {
  const target = typeof reqUrl === 'string'
   ? reqUrl
   : reqUrl instanceof URL
    ? reqUrl.href
    : reqUrl?.url
  if (target !== exactUrl) {
   throw new Error('Upstream request URL mismatch.')
  }
  const headers = new Headers(init.headers || undefined)
  if (token) {
   headers.set('Authorization', `Bearer ${token}`)
  } else {
   headers.delete('Authorization')
  }
  const reqSignal = combineSignals([baseSignal, init.signal], CALL_TIMEOUT_MS)
  const safeFetch = resolveSafeFetch()
  return safeFetch(exactUrl, {
   ...init,
   headers,
   redirect: 'error',
   signal: reqSignal
  })
 }

 return new StreamableHTTPClientTransport(parsed, {
  fetch: customFetch,
  requestInit: { redirect: 'error' },
  reconnectionOptions: {
   maxRetries: 0,
   initialReconnectionDelay: 1000,
   maxReconnectionDelay: 1000,
   reconnectionDelayGrowFactor: 1
  }
 })
}

function createStdioTransport(config) {
 if (!isAbsoluteExecutable(config.command)) {
  throw new Error('Upstream stdio command must be an absolute executable path.')
 }
 const rawArgs = config.args === undefined ? [] : config.args
 if (!Array.isArray(rawArgs) || rawArgs.length > 64) {
  throw new Error('Upstream stdio args must be an array of up to 64 strings.')
 }
 const args = rawArgs.map(arg => {
  if (typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0')) {
   throw new Error('Invalid upstream stdio argument.')
  }
  return arg
 })
 const env = buildMinimalStdioEnv(config.env)
 return new IsolatedStdioTransport({
  command: config.command,
  args,
  env
 })
}

async function openUpstream(config, signal, deps = {}) {
 if (!config || typeof config !== 'object') {
  throw new Error('Upstream config is required.')
 }
 if (signal?.aborted) {
  throw new Error('Upstream connection aborted.')
 }

 let transport
 if (config.type === 'https') {
  transport = createHttpsTransport(config, signal, deps)
 } else if (config.type === 'stdio') {
  transport = createStdioTransport(config)
 } else {
  throw new Error('Upstream config type must be "https" or "stdio".')
 }

 const client = new Client(
  { name: 'pc-use-upstream', version: '1.0.0' },
  { jsonSchemaValidator: inertJsonSchemaValidator }
 )
 let closed = false
 let closingPromise = null

 const onAbort = () => { void close() }

 const close = async () => {
  if (closingPromise) return closingPromise
  closed = true
  if (signal) signal.removeEventListener('abort', onAbort)
  closingPromise = (async () => {
   try { await client.close() } catch {}
   try { await transport.close() } catch {}
  })()
  return closingPromise
 }

 if (signal) signal.addEventListener('abort', onAbort, { once: true })
 client.onclose = () => {
  closed = true
  if (signal) signal.removeEventListener('abort', onAbort)
 }

 try {
  const connectSignal = combineSignals([signal], CONNECT_TIMEOUT_MS)
  await client.connect(transport, { signal: connectSignal, timeout: CONNECT_TIMEOUT_MS })
  if (closed || signal?.aborted) {
   await close()
   throw new Error('Upstream connection aborted.')
  }
 } catch (err) {
  await close()
  throw err
 }

 return {
  async list() {
   if (closed || signal?.aborted) throw new Error('Upstream connection closed.')
   const tools = []
   const seenCursors = new Set()
   let cursor
   for (let page = 0; page < MAX_LIST_PAGES && tools.length < MAX_TOOLS; page++) {
    const reqSignal = combineSignals([signal], LIST_TIMEOUT_MS)
    const res = await client.request(
     { method: 'tools/list', params: cursor ? { cursor } : undefined },
     ListToolsResultSchema,
     { signal: reqSignal, timeout: LIST_TIMEOUT_MS }
    )
    const batch = Array.isArray(res?.tools) ? res.tools : []
    for (const tool of batch) {
     tools.push(tool)
     if (tools.length >= MAX_TOOLS) break
    }
    const next = typeof res?.nextCursor === 'string' && res.nextCursor ? res.nextCursor : null
    if (!next || seenCursors.has(next) || tools.length >= MAX_TOOLS) break
    seenCursors.add(next)
    cursor = next
   }
   return tools
  },

  async call(name, args, callSignal) {
   if (closed || signal?.aborted || callSignal?.aborted) {
    throw new Error('Upstream connection closed or aborted.')
   }
   if (typeof name !== 'string' || !name.trim()) {
    throw new Error('Tool name is required.')
   }
   const reqSignal = combineSignals([signal, callSignal], CALL_TIMEOUT_MS)
   return client.callTool(
    { name, arguments: args && typeof args === 'object' ? args : {} },
    undefined,
    { signal: reqSignal, timeout: CALL_TIMEOUT_MS }
   )
  },

  async ping() {
   if (closed || signal?.aborted) throw new Error('Upstream connection closed.')
   const reqSignal = combineSignals([signal], PING_TIMEOUT_MS)
   await client.ping({ signal: reqSignal, timeout: PING_TIMEOUT_MS })
  },

  close
 }
}

module.exports = { openUpstream }
