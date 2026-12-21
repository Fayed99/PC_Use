'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseHTML } = require('linkedom')

function bootIntegrationApp(checkResult) {
  const { window } = parseHTML(fs.readFileSync('ui/index.html', 'utf8'))
  const { document } = window
  const calls = []
  const state = {
    folders: [],
    clients: [],
    upstreams: [],
    paused: true,
    log: [],
    pending: [],
    local: 'http://127.0.0.1:47663',
    volumes: []
  }
  const api = {
    async invoke(...args) {
      calls.push(args)
      if (args[0] === 'integrationCheck') return checkResult
      return structuredClone(state)
    },
    onChange() {}
  }
  const dialog = document.querySelector('dialog')
  dialog.open = false
  dialog.showModal = function () { this.open = true }
  dialog.close = function () { this.open = false }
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
  return { document, dialog, calls, tick, click }
}

test('integrationCheck button sits beside Add MCP server, calls invoke with no params, and ignores null cancel', async () => {
  const { document, dialog, calls, tick, click } = bootIntegrationApp(null)
  await tick()

  await click('aside [data-id=servers]')
  const panel = document.querySelector('#upstream-servers')
  a.ok(panel)
  const checkBtn = panel.querySelector('[data-act=integrationCheck]')
  const addBtn = panel.querySelector('[data-act=upstreamModal]')
  a.ok(checkBtn, 'Compatibility checker button must exist inside MCP servers panel')
  a.ok(addBtn)
  a.equal(checkBtn.parentElement, addBtn.parentElement)

  await click('#upstream-servers [data-act=integrationCheck]')
  const checkCall = calls.find(c => c[0] === 'integrationCheck')
  a.ok(checkCall)
  a.equal(checkCall.length, 1, 'invoke("integrationCheck") must be called with no params')
  a.equal(dialog.open, false, 'Cancelled check (null) must not open modal')
})

test('integrationCheck renders escaped read-only report explaining offline format check only', async () => {
  const report = {
    format: 'mcp-config <img src=x onerror=alert(1)>',
    status: 'compatible_with_warnings',
    entries: [
      {
        index: 1,
        status: 'supported',
        kind: 'https',
        reasons: ['Valid HTTPS endpoint', 'Note <b>escaped</b>']
      },
      {
        index: 2,
        status: 'unsupported',
        kind: 'stdio',
        reasons: ['Relative command path <script>bad()</script>']
      }
    ]
  }
  const { dialog, tick, click } = bootIntegrationApp(report)
  await tick()

  await click('aside [data-id=servers]')
  await click('#upstream-servers [data-act=integrationCheck]')
  a.equal(dialog.open, true)

  // Read-only modal (only Close button, no accept/install/grant button)
  const buttons = [...dialog.querySelectorAll('button[data-act]')]
  a.deepEqual(buttons.map(b => b.dataset.act), ['close'])

  // Explains offline format check only & supported local JSON formats
  a.match(dialog.textContent, /offline format check only/i)
  a.match(dialog.textContent, /no trust verification/i)
  a.match(dialog.textContent, /MCP configs/i)
  a.match(dialog.textContent, /MCP tool lists/i)
  a.match(dialog.textContent, /PC Use plugins/i)

  // All report fields escaped cleanly (no injected HTML elements)
  a.equal(dialog.querySelector('img'), null)
  a.equal(dialog.querySelector('script'), null)
  a.equal(dialog.querySelector('b'), null)
  a.ok(dialog.textContent.includes('mcp-config <img src=x onerror=alert(1)>'))
  a.ok(dialog.textContent.includes('compatible_with_warnings'))
  a.ok(dialog.textContent.includes('Note <b>escaped</b>'))
  a.ok(dialog.textContent.includes('Relative command path <script>bad()</script>'))
})
