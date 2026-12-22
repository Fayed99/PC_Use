'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')

const { DeviceLink } = require('../src/connectivity/device-link.cjs')

function makeMockTransport(handler, { connectDelayMs = 0, failConnect = false } = {}) {
  let closed = false
  let timer = null
  const transport = {
    onmessage: null,
    onerror: null,
    onclose: null,
    started: false,
    closed: false,
    sent: [],
    async start() {
      this.started = true
      if (connectDelayMs > 0) {
        await new Promise((resolve, reject) => {
          timer = setTimeout(resolve, connectDelayMs)
          transport._cancelStart = () => {
            clearTimeout(timer)
            reject(Error('transport closed'))
          }
        })
      }
      if (closed) throw Error('transport closed')
      if (failConnect) throw Error('ssh: Could not resolve hostname secret.internal')
    },
    async send(msg) {
      if (closed) throw Error('closed')
      this.sent.push(msg)
      if (msg.method === 'initialize') {
        queueMicrotask(() => {
          if (closed) return
          this.onmessage?.({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: msg.params?.protocolVersion || '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'mock-device', version: '1.0.0' },
            },
          })
        })
        return
      }
      if (msg.method === 'notifications/initialized') return
      if (msg.method === 'tools/call') {
        const res = await handler(msg.params, transport, msg)
        if (closed || res === undefined) return
        queueMicrotask(() => {
          if (closed) return
          this.onmessage?.({ jsonrpc: '2.0', id: msg.id, result: res })
        })
      }
    },
    async close() {
      if (closed) return
      closed = true
      this.closed = true
      if (this._cancelStart) this._cancelStart()
      this.onclose?.()
    },
  }
  return transport
}

test('constructor validates SSH alias and absolute config path strictly', () => {
  for (const alias of ['', '-proxy', '.dot', 'bad host', 'a/b', 'host*', 'a'.repeat(65)]) {
    a.throws(() => new DeviceLink({ alias, config: '/home/u/.ssh/config' }), /alias/i)
  }
  for (const config of ['', 'relative/config', './ssh_config', '/bad\npath']) {
    a.throws(() => new DeviceLink({ alias: 'dev-1.local', config }), /config/i)
  }
  const ok = new DeviceLink({ alias: 'work_box-1.lan', config: '/home/u/.ssh/config' })
  a.equal(ok.connected, false)
})

test('passes exact hardened ssh flags and constant remote command to transportFactory', async () => {
  let seenSpec = null
  const link = new DeviceLink(
    { alias: 'macbook-1', config: '/etc/pc-use/ssh_config' },
    spec => {
      seenSpec = spec
      return makeMockTransport(async () => ({
        content: [{ type: 'text', text: JSON.stringify({ ok: true }) }],
      }))
    }
  )

  const res = await link.call('ping', { a: 1 })
  a.deepEqual(res, { ok: true })
  a.equal(link.connected, true)
  a.deepEqual(seenSpec, {
    command: 'ssh',
    args: [
      '-F', '/etc/pc-use/ssh_config',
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
      'macbook-1',
      'pc-use-device',
    ],
  })
  await link.close()
  a.equal(link.connected, false)
})

test('simultaneous calls share a single connection and reconnect on next call after drop', async () => {
  let connects = 0
  let activeTransport = null
  const link = new DeviceLink(
    { alias: 'box1', config: '/tmp/ssh_cfg' },
    () => {
      connects += 1
      activeTransport = makeMockTransport(
        async params => ({
          content: [{ type: 'text', text: JSON.stringify({ echo: params.arguments.n }) }],
        }),
        { connectDelayMs: 25 }
      )
      return activeTransport
    }
  )

  const [r1, r2, r3] = await Promise.all([
    link.call('t', { n: 1 }),
    link.call('t', { n: 2 }),
    link.call('t', { n: 3 }),
  ])
  a.deepEqual([r1, r2, r3], [{ echo: 1 }, { echo: 2 }, { echo: 3 }])
  a.equal(connects, 1)

  // Drop transport -> connected becomes false -> next call reconnects
  await activeTransport.close()
  a.equal(link.connected, false)

  const r4 = await link.call('t', { n: 4 })
  a.deepEqual(r4, { echo: 4 })
  a.equal(connects, 2)
  await link.close()
})

test('sanitizes errors, rejects invalid responses, and never retries/replays failed calls', async () => {
  let toolCalls = 0
  let mode = 'error_flag'
  const link = new DeviceLink(
    { alias: 'box2', config: '/tmp/ssh_cfg' },
    () => makeMockTransport(async () => {
      toolCalls += 1
      if (mode === 'error_flag') {
        return { isError: true, content: [{ type: 'text', text: 'SECRET_STACK_TRACE /home/alice/key' }] }
      }
      if (mode === 'bad_json') {
        return { content: [{ type: 'text', text: 'not-json' }] }
      }
      if (mode === 'multi') {
        return { content: [{ type: 'text', text: '{}' }, { type: 'text', text: '{}' }] }
      }
      return { content: [{ type: 'text', text: '{"ok":1}' }] }
    })
  )

  await a.rejects(link.call('do_work', {}), err => {
    a.ok(!err.message.includes('SECRET_STACK_TRACE'))
    a.match(err.message, /Device call failed/i)
    return true
  })
  a.equal(toolCalls, 1)

  mode = 'bad_json'
  await a.rejects(link.call('do_work', {}), /Invalid response/i)
  a.equal(toolCalls, 2)

  mode = 'multi'
  await a.rejects(link.call('do_work', {}), /Invalid response/i)
  a.equal(toolCalls, 3)

  mode = 'ok'
  a.deepEqual(await link.call('do_work', {}), { ok: 1 })
  a.equal(toolCalls, 4)

  await link.close()
})

test('enforces connect and call timeouts and close() permanently cancels connecting and active sessions', async () => {
  // Connect timeout
  const slowConnect = new DeviceLink(
    { alias: 'slow1', config: '/tmp/ssh_cfg', connectTimeoutMs: 40 },
    () => makeMockTransport(async () => ({ content: [{ type: 'text', text: '{}' }] }), { connectDelayMs: 500 })
  )
  await a.rejects(slowConnect.call('ping', {}), /Device connection failed/i)
  a.equal(slowConnect.connected, false)
  await slowConnect.close()

  // Call timeout
  let calls = 0
  const slowCall = new DeviceLink(
    { alias: 'slow2', config: '/tmp/ssh_cfg', callTimeoutMs: 40 },
    () => makeMockTransport(async () => {
      calls += 1
      return undefined // hang forever
    })
  )
  await a.rejects(slowCall.call('hang', {}), /Device call failed/i)
  a.equal(calls, 1) // no retry
  await slowCall.close()

  // close() cancels in-flight connecting session permanently
  const closingConnect = new DeviceLink(
    { alias: 'box3', config: '/tmp/ssh_cfg' },
    () => makeMockTransport(async () => ({ content: [{ type: 'text', text: '{}' }] }), { connectDelayMs: 500 })
  )
  const pendingConnect = closingConnect.call('ping', {})
  await new Promise(r => setTimeout(r, 15))
  await closingConnect.close()
  await a.rejects(pendingConnect, /closed|failed/i)
  a.equal(closingConnect.connected, false)
  await a.rejects(closingConnect.call('ping', {}), /closed/i)

  // close() cancels active running call permanently
  const closingActive = new DeviceLink(
    { alias: 'box4', config: '/tmp/ssh_cfg' },
    () => makeMockTransport(async () => undefined)
  )
  const pendingCall = closingActive.call('hang', {})
  await new Promise(r => setTimeout(r, 20))
  await closingActive.close()
  await a.rejects(pendingCall, /closed|failed/i)
  a.equal(closingActive.connected, false)
  await a.rejects(closingActive.call('hang', {}), /closed/i)
})
