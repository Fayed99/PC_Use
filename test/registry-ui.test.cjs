'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseHTML } = require('linkedom')

function bootRegistryApp(handler) {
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
    async invoke(cmd, p) {
      calls.push({ cmd, p })
      if (cmd === 'registryBrowse') return handler(p)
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
  return { document, window, dialog, calls, tick, click }
}

const sampleItems = [
  {
    name: 'io.example/github',
    title: 'GitHub <img src=x onerror=alert(1)>',
    description: 'Manage issues and PRs <script>evil()</script>',
    version: '1.2.0',
    publisher: 'Example Corp',
    repository: 'https://github.com/example/mcp-github',
    options: [
      { transport: 'https', status: 'compatible', label: 'Remote HTTPS', reason: 'Standard HTTPS endpoint', url: 'https://mcp.example.com/github' }
    ]
  },
  {
    name: 'io.example/local-fs',
    title: 'Local Helper',
    description: 'Runs a local stdio binary',
    version: '0.4.0',
    publisher: 'Local Dev',
    repository: 'https://github.com/example/local-fs',
    options: [
      { transport: 'stdio', status: 'needs_setup', label: 'Local stdio', reason: 'Requires absolute binary path', url: '' }
    ]
  }
]

test('Browse registry opens read-only modal with cached action only, escapes metadata, uses details, and has no links/grants', async () => {
  const { document, dialog, calls, tick, click } = bootRegistryApp(async () => ({
    items: sampleItems,
    hasMore: true,
    updatedAt: 1700000000000,
    stale: true
  }))
  await tick()

  await click('aside [data-id=servers]')
  const openBtn = document.querySelector('#upstream-servers [data-act=registryOpen]')
  a.ok(openBtn, 'Browse registry button must exist inside MCP servers panel')
  await click('#upstream-servers [data-act=registryOpen]')

  const browseCalls = calls.filter(c => c.cmd === 'registryBrowse')
  a.equal(browseCalls.length, 1)
  a.deepEqual(JSON.parse(JSON.stringify(browseCalls[0].p)), { action: 'cached', search: '' })

  a.equal(dialog.open, true)
  a.ok(dialog.querySelectorAll('details.registry-item').length === 2)
  a.equal(dialog.querySelector('img'), null)
  a.equal(dialog.querySelector('script'), null)
  a.equal(dialog.querySelector('a'), null, 'Must not render clickable links')
  a.match(dialog.textContent, /stale|offline/i)
  a.match(dialog.textContent, /read-only/i)
  a.ok(dialog.textContent.includes('GitHub <img src=x onerror=alert(1)>'))
  a.ok(dialog.textContent.includes('Manage issues and PRs <script>evil()</script>'))
  a.ok(dialog.querySelector('[data-act=registryMore]'))
})

test('explicit search/refresh enforces min 3 chars or empty, load more fetches next page, and local filter works offline', async () => {
  const { window, dialog, calls, tick, click } = bootRegistryApp(async p => {
    if (p.action === 'cached') return { items: [], hasMore: false, updatedAt: 0, stale: false }
    if (p.action === 'refresh') return { items: sampleItems, hasMore: true, updatedAt: 1700000001000, stale: false }
    if (p.action === 'more') return {
      items: [...sampleItems, {
        name: 'io.example/extra',
        title: 'Extra Tool',
        description: 'Other transport',
        version: '0.1.0',
        publisher: 'Other',
        repository: '',
        options: [{ transport: 'other', status: 'unsupported', label: 'Custom', reason: 'Unsupported transport', url: '' }]
      }],
      hasMore: false,
      updatedAt: 1700000002000,
      stale: false
    }
    return { items: [], hasMore: false, updatedAt: 0, stale: false }
  })
  await tick()

  await click('aside [data-id=servers]')
  await click('#upstream-servers [data-act=registryOpen]')

  // Search with < 3 chars rejected without IPC
  const searchInput = dialog.querySelector('#registrySearch')
  searchInput.value = 'ab'
  await click('dialog [data-act=registryRefresh]')
  a.equal(calls.filter(c => c.cmd === 'registryBrowse').length, 1)
  a.match(dialog.querySelector('.problem').textContent, /3 characters/i)

  // Explicit search with >= 3 chars triggers refresh
  searchInput.value = 'git'
  await click('dialog [data-act=registryRefresh]')
  a.deepEqual(JSON.parse(JSON.stringify(calls.filter(c => c.cmd === 'registryBrowse').at(-1).p)), {
    action: 'refresh',
    search: 'git'
  })
  a.equal(dialog.querySelectorAll('details.registry-item').length, 2)

  // Load more triggers more action with same search
  await click('dialog [data-act=registryMore]')
  a.deepEqual(JSON.parse(JSON.stringify(calls.filter(c => c.cmd === 'registryBrowse').at(-1).p)), {
    action: 'more',
    search: 'git'
  })
  a.equal(dialog.querySelectorAll('details.registry-item').length, 3)

  // Local text + transport filters do NOT call IPC
  const countBefore = calls.length
  const filterInput = dialog.querySelector('#registryFilter')
  filterInput.value = 'stdio'
  filterInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  await tick()
  a.equal(calls.length, countBefore)
  a.equal(dialog.querySelectorAll('details.registry-item').length, 1)
  a.ok(dialog.querySelector('details.registry-item').textContent.includes('Local Helper'))

  filterInput.value = ''
  filterInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  await tick()
  const transportSel = dialog.querySelector('#registryTransport')
  const opts = [...transportSel.querySelectorAll('option')]
  opts.find(o => o.getAttribute('value') === 'https').selected = true
  transportSel.dispatchEvent(new window.Event('change', { bubbles: true }))
  await tick()
  a.equal(calls.length, countBefore)
  a.equal(dialog.querySelectorAll('details.registry-item').length, 1)
  a.ok(dialog.querySelector('details.registry-item').textContent.includes('io.example/github'))
})

test('closing registry modal while fetch is in flight does not reopen modal', async () => {
  let resolveFetch
  const { dialog, tick, click } = bootRegistryApp(() => new Promise(resolve => { resolveFetch = resolve }))
  await tick()

  await click('aside [data-id=servers]')
  await click('#upstream-servers [data-act=registryOpen]')
  a.equal(dialog.open, true)

  // Close while fetch is still pending
  await click('dialog [data-act=close]')
  a.equal(dialog.open, false)

  // Resolve in-flight fetch -> modal MUST stay closed
  resolveFetch({ items: sampleItems, hasMore: false, updatedAt: Date.now(), stale: false })
  await tick()
  await tick()
  a.equal(dialog.open, false)
  a.equal(dialog.innerHTML, '')
})
