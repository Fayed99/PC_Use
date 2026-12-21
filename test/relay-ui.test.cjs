'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseHTML } = require('linkedom')

function bootRelayApp(overrides = {}) {
  const { window } = parseHTML(fs.readFileSync('ui/index.html', 'utf8'))
  const { document } = window
  const events = []
  const state = {
    folders: [{ id: 'f1', name: 'Work', root: '/work', available: true }],
    clients: [{ id: 'c1', name: 'Claude', whole: false, rules: { f1: { read: 'allow' } } }],
    origin: '',
    connectionMethod: '',
    relay: { status: 'offline', origin: '' },
    paused: true,
    log: [],
    pending: [],
    local: 'http://127.0.0.1:47663',
    volumes: [],
    ...overrides
  }
  let onChangeCb = null
  const api = {
    async invoke(cmd, p) {
      events.push({ cmd, p })
      if (cmd === 'relayConnect') {
        state.origin = p.origin
        state.connectionMethod = 'relay'
        state.paused = true
        state.relay = { status: 'connecting', origin: p.origin }
        return { origin: p.origin, status: 'connecting' }
      }
      if (cmd === 'relayStop') {
        state.relay = { status: 'offline', origin: '' }
        return { status: 'offline' }
      }
      if (cmd === 'endpoint') {
        const addr = typeof p === 'string' ? p : p.address
        state.origin = addr
        state.connectionMethod = typeof p === 'string' ? 'relay' : p.method
        state.paused = true
        return structuredClone(state)
      }
      if (cmd === 'checkPermanent') {
        return { ok: true }
      }
      return structuredClone(state)
    },
    onChange(cb) { onChangeCb = cb }
  }
  const dialog = document.querySelector('dialog')
  dialog.open = false
  dialog.showModal = function () { this.open = true }
  dialog.close = function () {
    this.open = false
    this.dispatchEvent(new window.Event('close'))
  }
  const tick = () => new Promise(r => setImmediate(r))
  const click = async sel => {
    const el = document.querySelector(sel)
    a.ok(el, `Missing element: ${sel}`)
    el.click()
    await tick()
  }
  vm.runInContext(fs.readFileSync('ui/app.js', 'utf8'), vm.createContext({
    document, window, api, setTimeout, clearTimeout,
    structuredClone, console, navigator: {}, Intl, URL
  }))
  return {
    document, window, dialog, events, state, tick, click,
    async emitChange() { if (onChangeCb) onChangeCb(); await tick(); await tick() }
  }
}

test('Custom HTTPS relay keeps manual flow, shows self-hosted relay modal warnings, validates 43-char base64url token, clears secrets, and updates status from state', async () => {
  const { document, dialog, events, state, tick, click, emitChange } = bootRelayApp()
  await tick()

  await click('aside [data-id=setup]')
  await click('[data-act=permMethod][data-id=relay]')

  // Manual flow remains intact
  a.ok(document.querySelector('#relayUpstream'), 'Manual upstream field must remain')
  a.ok(document.querySelector('#origin'), 'Manual origin input must remain')
  a.ok(document.querySelector('[data-act=relayModal]'), 'Connect self-hosted relay button must exist')
  a.equal(document.querySelector('[data-act=relayStop]'), null, 'Disconnect button hidden while offline')

  // Open modal and check trust warnings
  await click('[data-act=relayModal]')
  a.equal(dialog.open, true)
  a.match(dialog.textContent, /all traffic/i)
  a.match(dialog.textContent, /secrets/i)
  a.match(dialog.textContent, /pauses sharing/i)
  a.match(dialog.textContent, /in memory/i)

  // Closing modal clears private JSON bundle (token)
  const field = dialog.querySelector('#relayBundle')
  a.ok(field)
  a.equal(field.getAttribute("type"),"password")
  const secretToken = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdE'
  a.equal(secretToken.length, 43)
  field.value = JSON.stringify({ origin: 'https://mcp.example.com', token: secretToken })
  await click('dialog [data-act=close]')
  a.equal(dialog.open, false)
  a.equal(field.value, '', 'Relay bundle field must be cleared on close')
  a.equal(events.some(e => e.cmd === 'relayConnect'), false)

  // Invalid origin and invalid token lengths/chars rejected
  await click('[data-act=relayModal]')
  const field2 = dialog.querySelector('#relayBundle')
  field2.value = JSON.stringify({ origin: 'http://insecure.example.com', token: secretToken })
  await click('dialog [data-act=relayConnect]')
  a.equal(events.some(e => e.cmd === 'relayConnect'), false)
  a.match(dialog.querySelector('.problem').textContent, /https/i)

  for (const badToken of ['short', 'a'.repeat(42), 'a'.repeat(44), 'a'.repeat(42) + '+']) {
    field2.value = JSON.stringify({ origin: 'https://mcp.example.com', token: badToken })
    await click('dialog [data-act=relayConnect]')
    a.equal(events.some(e => e.cmd === 'relayConnect'), false)
    a.match(dialog.querySelector('.problem').textContent, /43 base64url/i)
  }

  // Valid bundle invokes relayConnect only (no extra endpoint call), clears field, never leaks token, shows connecting
  field2.value = JSON.stringify({ origin: 'https://mcp.example.com', token: secretToken })
  await click('dialog [data-act=relayConnect]')
  a.equal(field2.value, '')
  a.equal(dialog.open, false)

  const connectCall = events.find(e => e.cmd === 'relayConnect')
  a.deepEqual(JSON.parse(JSON.stringify(connectCall.p)), {
    origin: 'https://mcp.example.com',
    token: secretToken
  })
  a.equal(events.some(e => e.cmd === 'endpoint'), false, 'relayConnect saves address itself; no extra endpoint call')

  // Secret token must NEVER appear anywhere in rendered DOM
  a.ok(!document.body.innerHTML.includes(secretToken), 'Relay token must never be rendered in DOM')

  // Status starts as connecting with saved origin, Disconnect visible, Check link & Get pairing code enabled
  a.ok(document.querySelector('[data-act=relayStop]'))
  a.match(document.querySelector('#relay-status').textContent, /connecting/i)
  a.ok(document.querySelector('#relay-status').textContent.includes('https://mcp.example.com'))
  a.equal(document.querySelector('[data-act=checkPermanent]').disabled, false)
  a.equal(document.querySelector('[data-act=setupStart][data-id=pair]').disabled, false)

  // Automatic status update from state (connecting -> online)
  state.relay = { status: 'online', origin: 'https://mcp.example.com' }
  await emitChange()
  a.match(document.querySelector('#relay-status').textContent, /online/i)

  // Disconnect calls relayStop and hides disconnect button
  await click('[data-act=relayStop]')
  a.equal(events.some(e => e.cmd === 'relayStop'), true)
  a.equal(document.querySelector('[data-act=relayStop]'), null)
  a.match(document.querySelector('#relay-status').textContent, /offline/i)
})

test('displays reconnecting and rejected relay states accurately', async () => {
  const reconnecting = bootRelayApp({ relay: { status: 'reconnecting', origin: 'https://r.example.com' } })
  await reconnecting.tick()
  await reconnecting.click('aside [data-id=setup]')
  await reconnecting.click('[data-act=permMethod][data-id=relay]')
  a.match(reconnecting.document.querySelector('#relay-status').textContent, /reconnecting/i)
  a.ok(reconnecting.document.querySelector('[data-act=relayStop]'))

  const rejected = bootRelayApp({ relay: { status: 'rejected', origin: 'https://r.example.com' } })
  await rejected.tick()
  await rejected.click('aside [data-id=setup]')
  await rejected.click('[data-act=permMethod][data-id=relay]')
  a.match(rejected.document.querySelector('#relay-status').textContent, /rejected/i)
  a.equal(rejected.document.querySelector('[data-act=relayStop]'), null)
})
