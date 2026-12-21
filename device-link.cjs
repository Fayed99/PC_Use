'use strict'

const path = require('node:path')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')

const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const REMOTE_COMMAND = 'pc-use-device'
const CONNECT_TIMEOUT_MS = 10_000
const CALL_TIMEOUT_MS = 150_000

function validateAlias(alias) {
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) {
    throw Error('Invalid SSH alias.')
  }
  return alias
}

function validateConfig(config) {
  if (typeof config !== 'string' || !config || /[\x00-\x1f\x7f]/.test(config)) {
    throw Error('Invalid SSH config path.')
  }
  const isAbs = path.isAbsolute(config) || path.win32.isAbsolute(config)
  if (!isAbs) {
    throw Error('SSH config path must be absolute.')
  }
  return config
}

function buildSshArgs(alias, config) {
  return [
    '-F', config,
    '-T',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no',
    '-o', 'IdentitiesOnly=yes',
    '-o', 'BatchMode=yes',
    '-o', 'ClearAllForwardings=yes',
    '-o', 'ForwardAgent=no',
    '-o', 'ForwardX11=no',
    '-o', 'PermitLocalCommand=no',
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'ConnectTimeout=6',
    '-o', 'ServerAliveInterval=10',
    '-o', 'ServerAliveCountMax=2',
    alias,
    REMOTE_COMMAND,
  ]
}

function defaultTransportFactory({ command, args }) {
  return new StdioClientTransport({
    command,
    args,
    stderr: 'ignore',
    env: process.env.SSH_AUTH_SOCK ? {SSH_AUTH_SOCK:process.env.SSH_AUTH_SOCK} : {},
  })
}

function withTimer(promise, ms, onTimeout) {
  let timer
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { onTimeout?.() } catch {}
      reject(Error('Timed out'))
    }, ms)
  })
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer))
}

class DeviceLink {
  constructor(options = {}, transportFactory) {
    if (!options || typeof options !== 'object') {
      throw Error('DeviceLink options are required.')
    }
    this._alias = validateAlias(options.alias)
    this._config = validateConfig(options.config)
    this._sshArgs = buildSshArgs(this._alias, this._config)
    this._transportFactory = typeof transportFactory === 'function' ? transportFactory : defaultTransportFactory
    this._connectTimeoutMs = Number(options.connectTimeoutMs) > 0 ? Number(options.connectTimeoutMs) : CONNECT_TIMEOUT_MS
    this._callTimeoutMs = Number(options.callTimeoutMs) > 0 ? Number(options.callTimeoutMs) : CALL_TIMEOUT_MS

    this._closed = false
    this._session = null
    this._connecting = null
    this._pendingConnect = null
    this._activeAborts = new Set()
  }

  get connected() {
    return !this._closed && this._session !== null
  }

  async _teardown(session) {
    if (!session) return
    if (this._session === session) this._session = null
    try { await session.client?.close?.() } catch {}
    try { await session.transport?.close?.() } catch {}
  }

  async _connect() {
    if (this._closed) throw Error('Device link is closed.')
    if (this._session) return this._session
    if (this._connecting) return this._connecting

    const run = (async () => {
      const transport = this._transportFactory({
        command: 'ssh',
        args: [...this._sshArgs],
      })
      const client = new Client({ name: 'pc-use-device-link', version: '1.0.0' })
      const session = { client, transport }
      this._pendingConnect = session

      const prevOnClose = client.onclose
      client.onclose = () => {
        if (this._session === session) this._session = null
        try { prevOnClose?.() } catch {}
      }

      try {
        await withTimer(
          client.connect(transport, { timeout: this._connectTimeoutMs }),
          this._connectTimeoutMs,
          () => {
            try { transport.close?.() } catch {}
            try { client.close?.() } catch {}
          }
        )
        if (this._closed) {
          await this._teardown(session)
          throw Error('Device link is closed.')
        }
        this._session = session
        return session
      } catch (err) {
        await this._teardown(session)
        if (this._closed) throw Error('Device link is closed.')
        throw Error('Device connection failed.')
      } finally {
        if (this._pendingConnect === session) this._pendingConnect = null
      }
    })()

    this._connecting = run
    try {
      return await run
    } finally {
      if (this._connecting === run) this._connecting = null
    }
  }

  async call(name, args = {}, signal) {
    signal?.throwIfAborted()
    if (this._closed) throw Error('Device link is closed.')
    if (typeof name !== 'string' || !name.trim() || name.length > 128) {
      throw Error('Invalid device call arguments.')
    }
    if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) {
      throw Error('Invalid device call arguments.')
    }

    const session = await this._connect()
    if (this._closed) throw Error('Device link is closed.')

    signal?.throwIfAborted()
    const ac = new AbortController()
    this._activeAborts.add(ac)

    let result
    try {
      result = await withTimer(
        session.client.callTool(
          { name: name.trim(), arguments: args || {} },
          undefined,
          { timeout: this._callTimeoutMs, signal: signal ? AbortSignal.any([ac.signal, signal]) : ac.signal }
        ),
        this._callTimeoutMs,
        () => ac.abort()
      )
    } catch {
      await this._teardown(session)
      if (this._closed) throw Error('Device link is closed.')
      throw Error('Device call failed.')
    } finally {
      this._activeAborts.delete(ac)
    }

    if (this._closed) throw Error('Device link is closed.')
    if (!result || typeof result !== 'object') {
      throw Error('Invalid response from device.')
    }
    if (result.isError === true) {
      throw Error('Device call failed.')
    }
    if (
      !Array.isArray(result.content) ||
      result.content.length !== 1 ||
      !result.content[0] ||
      result.content[0].type !== 'text' ||
      typeof result.content[0].text !== 'string'
    ) {
      throw Error('Invalid response from device.')
    }

    try {
      return JSON.parse(result.content[0].text)
    } catch {
      throw Error('Invalid response from device.')
    }
  }

  async close() {
    this._closed = true
    for (const ac of this._activeAborts) {
      try { ac.abort() } catch {}
    }
    this._activeAborts.clear()

    const pending = this._pendingConnect
    this._pendingConnect = null
    const current = this._session
    this._session = null

    await Promise.all([
      this._teardown(pending),
      this._teardown(current),
    ])
  }
}

module.exports = { DeviceLink }
