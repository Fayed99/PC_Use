'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseHTML } = require('linkedom')

function bootPluginApp(overrides = {}) {
  const { window } = parseHTML(fs.readFileSync('ui/index.html', 'utf8'))
  const { document } = window
  const events = []
  const folder = { id: 'f1', name: 'Workspace', root: '/workspace', available: true }
  const state = {
    folders: [folder],
    clients: [{
      id: 'c1',
      name: 'Claude',
      whole: false,
      rules: { f1: { read: 'allow', browse: 'allow' } }
    }],
    pluginCatalog: [
      {
        builtin: true,
        digest: 'dig-builtin-1',
        manifest: {
          id: 'builtin.summary',
          name: 'Built-in Summary',
          description: 'Summarizes README files',
          version: '1.0.0',
          tools: [{ name: 'read_readme', description: 'Reads README', op: 'read', args: { path: 'README.md' } }]
        }
      },
      {
        builtin: false,
        digest: 'dig-custom-1',
        manifest: {
          id: 'custom.xss',
          name: 'Custom <img src=x onerror=alert(1)>',
          description: 'Desc <script>evil()</script>',
          version: '0.2.0',
          tools: [{ name: 'inspect_notes', description: 'Read notes', op: 'read', args: { path: 'notes/<b>a.txt</b>' } }]
        }
      }
    ],
    pluginGrants: {},
    paused: false,
    log: [],
    pending: [],
    local: 'http://127.0.0.1:47663',
    volumes: [],
    ...overrides
  }
  let pickResult = null
  const api = {
    async invoke(cmd, p) {
      events.push({ cmd, p })
      if (cmd === 'pluginPick') return pickResult
      if (cmd === 'pluginInstall') {
        state.pluginCatalog.push({ builtin: false, digest: 'dig-new', manifest: p })
        return { installed: true }
      }
      if (cmd === 'pluginRemove') {
        state.pluginCatalog = state.pluginCatalog.filter(x => x.manifest.id !== p)
        return { removed: true }
      }
      if (cmd === 'pluginGrant') {
        state.pluginGrants[p.id] = p.plugins.map(x => x.id)
        return { granted: true }
      }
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
  return {
    document, dialog, events, state, tick, click,
    setPickResult(v) { pickResult = v }
  }
}

test('plugin catalog under Plugins & skills escapes HTML, installs after explicit review, and removes custom plugins with confirmation', async () => {
  const app = bootPluginApp()
  const { document, dialog, events, tick, click } = app
  await tick()

  await click('aside [data-id=library]')
  const catalog = document.querySelector('#plugin-catalog')
  a.ok(catalog, 'Plugin catalog details element must exist under Plugins & skills')
  a.equal(catalog.hasAttribute('open'), true, 'Plugin catalog must start expanded')

  // No raw HTML injection in catalog
  a.equal(catalog.querySelector('img'), null)
  a.equal(catalog.querySelector('script'), null)
  a.equal(catalog.querySelectorAll(".plugin-card").length, 2)
  a.equal(catalog.querySelectorAll(".plugin-card details[open]").length, 0)
  a.equal(catalog.querySelectorAll(".plugin-card details .plugin-tools").length, 2)
  a.ok(catalog.textContent.includes('Built-in Summary'))
  a.ok(catalog.textContent.includes('Custom <img src=x onerror=alert(1)>'))
  a.ok(catalog.textContent.includes('notes/<b>a.txt</b>'))

  // Built-in has no remove button; custom does
  a.equal(catalog.querySelector('[data-act=pluginRemoveConfirm][data-id="builtin.summary"]'), null)
  a.ok(catalog.querySelector('[data-act=pluginRemoveConfirm][data-id="custom.xss"]'))

  // Cancelled pluginPick does nothing
  app.setPickResult(null)
  await click('[data-act=pluginPick]')
  a.equal(dialog.open, false)
  a.equal(events.some(e => e.cmd === 'pluginInstall'), false)

  // pluginPick returning manifest shows escaped JSON for review before install
  const manifest = {
    id: 'custom.picked',
    name: 'Picked <b>Plugin</b>',
    description: 'Safe review',
    version: '1.2.3',
    tools: [{ name: 't1', description: 'Read file', op: 'read', args: { path: 'a.txt' } }]
  }
  app.setPickResult(manifest)
  await click('[data-act=pluginPick]')
  a.equal(dialog.open, true)
  a.equal(dialog.querySelector('b'), null, 'Manifest JSON preview must be HTML-escaped')
  a.ok(dialog.textContent.includes('Picked <b>Plugin</b>'))
  a.equal(events.some(e => e.cmd === 'pluginInstall'), false, 'Must wait for explicit install')

  await click('dialog [data-act=pluginInstall]')
  a.deepEqual(JSON.parse(JSON.stringify(events.find(e => e.cmd === 'pluginInstall').p)), manifest)
  a.equal(dialog.open, false)

  // Remove custom plugin requires explicit confirmation
  await click('[data-act=pluginRemoveConfirm][data-id="custom.xss"]')
  a.equal(dialog.open, true)
  a.equal(dialog.querySelector('img'), null)
  a.equal(events.some(e => e.cmd === 'pluginRemove'), false)
  await click('dialog [data-act=pluginRemove]')
  a.equal(events.find(e => e.cmd === 'pluginRemove').p, 'custom.xss')
  a.equal(document.querySelector('[data-act=pluginRemoveConfirm][data-id="custom.xss"]'), null)
})

test('per-connection Plugins modal is unchecked by default, shows op/path, enforces sharing on, and applies grants with digests', async () => {
  // When sharing is paused, applying grants is blocked
  const pausedApp = bootPluginApp({ paused: true })
  await pausedApp.tick()
  await pausedApp.click('aside [data-id=clients]')
  await pausedApp.click('[data-act=plugins][data-id=c1]')
  a.equal(pausedApp.dialog.open, true)
  a.match(pausedApp.dialog.textContent, /paused/i)
  a.equal(pausedApp.dialog.querySelector('[data-act=pluginGrant]'), null)
  for (const box of pausedApp.dialog.querySelectorAll('input[data-plugin-id]')) {
    a.equal(Boolean(box.checked), false)
    a.equal(box.disabled, true)
  }

  // When sharing is on, checkboxes start unchecked, show tools/op/path, and apply sends {id, plugins:[{id, digest}]}
  const liveApp = bootPluginApp({ paused: false })
  await liveApp.tick()
  await liveApp.click('aside [data-id=clients]')
  await liveApp.click('[data-act=plugins][data-id=c1]')
  a.equal(liveApp.dialog.open, true)
  a.equal(liveApp.dialog.querySelector('img'), null)
  a.ok(liveApp.dialog.textContent.includes('read_readme'))
  a.ok(liveApp.dialog.textContent.includes('README.md'))
  a.ok(liveApp.dialog.textContent.includes('notes/<b>a.txt</b>'))

  const boxes = [...liveApp.dialog.querySelectorAll('input[data-plugin-id]')]
  a.equal(boxes.length, 2)
  a.equal(boxes.every(b => !b.checked), true, 'Plugins must be unchecked by default')

  boxes[0].checked = true
  await liveApp.click('dialog [data-act=pluginGrant]')
  const grantCall = liveApp.events.find(e => e.cmd === 'pluginGrant')
  a.deepEqual(JSON.parse(JSON.stringify(grantCall.p)), {
    id: 'c1',
    plugins: [{ id: 'builtin.summary', digest: 'dig-builtin-1' }]
  })
  a.equal(liveApp.dialog.open, false)
  a.ok(liveApp.events.filter(e => e.cmd === 'state').length >= 2, 'sync called after pluginGrant')
})
