'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseHTML } = require('linkedom')

function bootUpstreamApp(overrides = {}) {
  const { window } = parseHTML(fs.readFileSync('ui/index.html', 'utf8'))
  const { document } = window
  const events = []
  const state = {
    folders: [{ id: 'f1', name: 'Work', root: '/work', available: true }],
    clients: [
      { id: 'c1', name: 'Claude', whole: false, rules: { f1: { read: 'allow' } } },
      { id: 'c2', name: 'Gemini', whole: false, rules: { f1: { read: 'allow' } } }
    ],
    upstreams: [
      {
        id: 'github',
        type: 'https',
        status: 'connected',
        tools: [
          { name: 'create_issue', fields: ['repo', 'title'], description: 'UNTRUSTED <img src=x onerror=alert(1)>' },
          { name: 'list_prs', fields: ['repo'] }
        ],
        grants: { c1: ['list_prs'] }
      }
    ],
    paused: false,
    log: [],
    pending: [],
    local: 'http://127.0.0.1:47663',
    volumes: [],
    ...overrides
  }
  const api = {
    async invoke(cmd, p) {
      events.push({ cmd, p })
      if (cmd === 'upstreamConnect') {
        state.upstreams.push({
          id: p.id,
          type: p.type,
          status: 'connected',
          tools: [{ name: 'run', fields: ['query'] }],
          grants: {}
        })
        return { connected: true }
      }
      if (cmd === 'upstreamRemove') {
        state.upstreams = state.upstreams.filter(u => u.id !== p)
        return { removed: true }
      }
      if (cmd === 'upstreamGrant') {
        const u = state.upstreams.find(x => x.id === p.id)
        if (u) u.grants[p.clientId] = [...p.tools]
        return { granted: true }
      }
      return structuredClone(state)
    },
    onChange() {}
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
  return { document, window, dialog, events, state, tick, click }
}

test('collapsed MCP servers panel renders tools/fields without untrusted descriptions, toggles per-connection grants, and removes servers', async () => {
  const { document, window, events, tick, click } = bootUpstreamApp()
  await tick()

  await click('aside [data-id=clients]')
  const panel = document.querySelector('#upstream-servers')
  a.ok(panel, 'MCP servers details panel must exist under Connections')
  a.equal(panel.hasAttribute('open'), false, 'MCP servers panel must start collapsed')

  // Shows tool names and fields, never untrusted descriptions or raw HTML
  a.ok(panel.textContent.includes('github'))
  a.ok(panel.textContent.includes('create_issue'))
  a.ok(panel.textContent.includes('repo, title'))
  a.ok(!panel.textContent.includes('UNTRUSTED'), 'Must not render untrusted tool descriptions')
  a.equal(panel.querySelector('img'), null)
  a.match(panel.textContent, /paus(e|ing)/i)
  a.match(panel.textContent, /approval/i)

  // Check create_issue for c1 -> invokes upstreamGrant with ['create_issue', 'list_prs']
  const box = panel.querySelector('input[data-upstream-id="github"][data-client-id="c1"][data-tool-name="create_issue"]')
  a.ok(box, 'Tool checkbox for c1 must exist')
  box.checked = true
  box.dispatchEvent(new window.Event('change', { bubbles: true }))
  await tick()

  const grantCall = events.find(e => e.cmd === 'upstreamGrant')
  a.ok(grantCall)
  a.equal(grantCall.p.id, 'github')
  a.equal(grantCall.p.clientId, 'c1')
  a.deepEqual([...grantCall.p.tools].sort(), ['create_issue', 'list_prs'])

  // Remove upstream server
  await click('[data-act=upstreamRemove][data-id=github]')
  a.equal(events.find(e => e.cmd === 'upstreamRemove').p, 'github')
  a.equal(document.querySelector('[data-act=upstreamRemove][data-id=github]'), null)
})

test('add MCP server modal warns about local execution & HTTPS trust, validates JSON, connects, and clears secrets on close', async () => {
  const { document, dialog, events, tick, click } = bootUpstreamApp({ upstreams: [] })
  await tick()

  await click('aside [data-id=clients]')
  await click('[data-act=upstreamModal]')
  a.equal(dialog.open, true)
  a.match(dialog.textContent, /local code/i)
  a.match(dialog.textContent, /HTTPS/i)

  // Rejects relative stdio command path
  const field = dialog.querySelector('#upstreamConfig')
  a.ok(field)
  field.value = JSON.stringify({ id: 'bad', type: 'stdio', command: 'relative/bin', args: [] })
  await click('dialog [data-act=upstreamConnect]')
  a.equal(events.some(e => e.cmd === 'upstreamConnect'), false)
  a.match(dialog.querySelector('.problem').textContent, /absolute/i)

  // Closing modal clears secret token from textarea
  field.value = JSON.stringify({ id: 'secret', type: 'https', url: 'https://mcp.example.com', token: 'top-secret-tok' })
  await click('dialog [data-act=close]')
  a.equal(dialog.open, false)
  a.equal(field.value, '', 'Secrets must be cleared on modal close')

  // Valid stdio config connects and syncs
  await click('[data-act=upstreamModal]')
  const field2 = dialog.querySelector('#upstreamConfig')
  const validCfg = { id: 'local-tool', type: 'stdio', command: '/usr/local/bin/mcp-srv', args: ['--read'], env: { API_KEY: 's3cr3t' } }
  field2.value = JSON.stringify(validCfg)
  await click('dialog [data-act=upstreamConnect]')
  a.equal(field2.value, '')
  a.equal(dialog.open, false)
  a.deepEqual(JSON.parse(JSON.stringify(events.find(e => e.cmd === 'upstreamConnect').p)), validCfg)
  a.ok(document.querySelector('#upstream-servers').textContent.includes('local-tool'))
})

test('Approvals for r.op === upstream show server/tool path, escaped untrusted arguments, and external effects warning', async () => {
  const { document, tick, click } = bootUpstreamApp({
    pending: [{
      key: 'up-1',
      client: 'Claude',
      workspace: 'External',
      op: 'upstream',
      path: 'github/create_issue',
      details: { repo: 'org/app', body: '<img src=x onerror=alert(1)>' },
      expires: Date.now() + 60000
    }]
  })
  await tick()

  await click('aside [data-id=requests]')
  const card = document.querySelector('.approval')
  a.ok(card)
  a.ok(card.textContent.includes('github/create_issue'))
  a.match(card.textContent, /external effects/i)
  a.match(card.textContent, /untrusted arguments/i)
  a.equal(card.querySelector('img'), null, 'Upstream arguments must be HTML-escaped')
  a.ok(card.textContent.includes('<img src=x onerror=alert(1)>'))
})
