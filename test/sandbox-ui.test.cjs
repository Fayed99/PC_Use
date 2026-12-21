'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseHTML } = require('linkedom')

function bootApp(initialState = {}) {
  const { window } = parseHTML(fs.readFileSync('ui/index.html', 'utf8'))
  const { document } = window
  const events = []
  const folder = { id: 'abc', name: 'Project', root: '/project', available: true }
  const state = {
    folders: [folder],
    clients: [],
    paused: true,
    log: [],
    pending: [],
    local: 'http://127.0.0.1:47663',
    volumes: [],
    ...initialState
  }
  const api = {
    async invoke(cmd, p) {
      events.push({ cmd, p })
      if (cmd === 'pick') return folder
      if (cmd === 'save') {
        const saved = JSON.parse(JSON.stringify({ ...p, id: p.id || 'conn-1' }))
        const idx = state.clients.findIndex(c => c.id === saved.id)
        if (idx >= 0) state.clients[idx] = saved
        else state.clients.push(saved)
        return saved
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
  const click = async selector => {
    const el = document.querySelector(selector)
    a.ok(el, `Missing element: ${selector}`)
    el.click()
    await tick()
  }
  const setVal = async (selector, value) => {
    const el = document.querySelector(selector)
    a.ok(el, `Missing input: ${selector}`)
    el.value = String(value)
    el.dispatchEvent(new window.Event('input', { bubbles: true }))
    await tick()
  }
  const ctx = vm.createContext({
    document, window, api, setTimeout, clearTimeout,
    structuredClone, console, navigator: {}, Intl, URL
  })
  vm.runInContext(fs.readFileSync('ui/app.js', 'utf8'), ctx)
  return { document, window, dialog, events, state, tick, click, setVal }
}

test('sandbox card renders after inputScopeCard with native default and produces exact shapes for docker, podman, bubblewrap, and native', async () => {
  const { document, events, tick, click, setVal } = bootApp()
  await tick()

  await click('.sharing-console [data-act=new]')
  await click('[data-act=pick]')

  // Positioned right after input-scope-section
  const inputScope = document.querySelector('#input-scope-section')
  const sandboxSection = document.querySelector('#sandbox-section')
  a.ok(inputScope, 'inputScopeCard should exist')
  a.ok(sandboxSection, 'sandbox-section should exist')
  a.equal(inputScope.nextElementSibling, sandboxSection)

  // Default mode is native
  a.equal(document.querySelector('[data-act=sandboxMode][data-id=native]').getAttribute('aria-pressed'), 'true')
  a.equal(document.querySelector('#sandbox-image'), null)

  // Save native connection
  await click('[data-act=review]')
  await click('[data-act=commit]')
  a.deepEqual(JSON.parse(JSON.stringify(events.find(e => e.cmd === 'save').p.sandbox)), { mode: 'native' })

  // Switch to restricted + docker (default image & limits)
  await click('#content [data-act=edit]')
  await click('[data-act=sandboxMode][data-id=restricted]')
  a.equal(document.querySelector('[data-act=sandboxBackend][data-id=docker]').getAttribute('aria-pressed'), 'true')
  a.equal(document.querySelector('#sandbox-image').value, 'node:24-bookworm-slim')
  a.equal(document.querySelector('#sandbox-cpus').value, '2')
  a.equal(document.querySelector('#sandbox-memory').value, '512')
  a.equal(document.querySelector('#sandbox-pids').value, '128')
  a.equal(document.querySelector('#sandbox-storage').value, '128')

  // Switch to podman and customize image + limits
  await click('[data-act=sandboxBackend][data-id=podman]')
  await setVal('#sandbox-image', 'python:3.12-slim')
  await setVal('#sandbox-cpus', '4')
  await setVal('#sandbox-memory', '1024')
  await setVal('#sandbox-pids', '256')
  await setVal('#sandbox-storage', '512')

  await click('[data-act=review]')
  await click('[data-act=commit]')
  a.deepEqual(JSON.parse(JSON.stringify(events.filter(e => e.cmd === 'save').at(-1).p.sandbox)), {
    mode: 'restricted',
    backend: 'podman',
    image: 'python:3.12-slim',
    limits: { cpus: 4, memoryMB: 1024, pids: 256, storageMB: 512 }
  })

  // Re-open editor: hydrates saved podman config; switch to disposable + bubblewrap
  await click('#content [data-act=edit]')
  a.equal(document.querySelector('#sandbox-image').value, 'python:3.12-slim')
  await click('[data-act=sandboxMode][data-id=disposable]')
  await click('[data-act=sandboxBackend][data-id=bubblewrap]')
  a.equal(document.querySelector('#sandbox-image'), null)
  a.equal(document.querySelector('#sandbox-cpus'), null)
  a.equal(document.querySelector('#sandbox-storage').value, '512')
  await setVal('#sandbox-storage', '256')

  await click('[data-act=review]')
  await click('[data-act=commit]')
  a.deepEqual(JSON.parse(JSON.stringify(events.filter(e => e.cmd === 'save').at(-1).p.sandbox)), {
    mode: 'disposable',
    backend: 'bubblewrap',
    limits: { storageMB: 256 }
  })

  // Switching from bubblewrap to development (bridge network) disables bubblewrap and falls back to docker
  await click('#content [data-act=edit]')
  await click('[data-act=sandboxMode][data-id=development]')
  a.equal(document.querySelector('[data-act=sandboxBackend][data-id=bubblewrap]').disabled, true)
  a.equal(document.querySelector('[data-act=sandboxBackend][data-id=docker]').getAttribute('aria-pressed'), 'true')
  a.equal(document.querySelector('#sandbox-image').value, 'node:24-bookworm-slim')
  await click('[data-act=review]')
  await click('[data-act=commit]')
  a.deepEqual(JSON.parse(JSON.stringify(events.filter(e => e.cmd === 'save').at(-1).p.sandbox)), {
    mode: 'development',
    backend: 'docker',
    image: 'node:24-bookworm-slim',
    limits: { cpus: 2, memoryMB: 512, pids: 128, storageMB: 256 }
  })
})

test('validates required local image and integer limit ranges before review/save', async () => {
  const { document, dialog, events, tick, click, setVal } = bootApp()
  await tick()

  await click('.sharing-console [data-act=new]')
  await click('[data-act=pick]')
  await click('[data-act=sandboxMode][data-id=restricted]')

  // Empty image rejected
  await setVal('#sandbox-image', '   ')
  await click('[data-act=review]')
  a.equal(dialog.open, false)
  a.match(document.querySelector('#message').textContent, /image/i)
  await setVal('#sandbox-image', 'node:24-bookworm-slim')

  // Out-of-range integer limits rejected
  for (const [sel, bad, good] of [
    ['#sandbox-cpus', '9', '2'],
    ['#sandbox-cpus', '0', '2'],
    ['#sandbox-memory', '64', '512'],
    ['#sandbox-memory', '9000', '512'],
    ['#sandbox-pids', '8', '128'],
    ['#sandbox-pids', '600', '128'],
    ['#sandbox-storage', '8', '128'],
    ['#sandbox-storage', '4096', '128']
  ]) {
    await setVal(sel, bad)
    await click('[data-act=review]')
    a.equal(dialog.open, false, `Should reject ${sel}=${bad}`)
    await setVal(sel, good)
  }

  // Valid values open review
  await click('[data-act=review]')
  a.equal(dialog.open, true)
  a.equal(events.some(e => e.cmd === 'save'), false)
})

test('draftSnapshot detects sandbox edits and summary, review, and trusted session show accurate warnings', async () => {
  const { document, dialog, tick, click, setVal } = bootApp({
    clients: [{
      id: 'c1',
      name: 'Dev Bot',
      whole: false,
      inputApps: [],
      sandbox: {
        mode: 'development',
        backend: 'docker',
        image: 'node:24-bookworm-slim',
        limits: { cpus: 2, memoryMB: 512, pids: 128, storageMB: 128 }
      },
      rules: { abc: { execute_command: 'ask', terminal_start: 'ask' } }
    }]
  })
  await tick()

  // Connections summary displays command environment details
  await click('aside [data-id=clients]')
  const connText = document.querySelector('#content').textContent
  a.match(connText, /Command environment/i)
  a.match(connText, /development/i)
  a.match(connText, /bridge network/i)
  a.match(connText, /node:24-bookworm-slim/)

  // Trusted session dialog includes sandbox warning (network access, filtered copy, discarded changes, workflows)
  await click('[data-act=trust]')
  a.equal(dialog.open, true)
  a.match(dialog.textContent, /network/i)
  a.match(dialog.textContent, /filtered copy/i)
  a.match(dialog.textContent, /discard/i)
  a.match(dialog.textContent, /workflow/i)
  await click('dialog [data-act=close]')

  // Edit connection -> change sandbox limit -> draftSnapshot detects unsaved change
  await click('#content [data-act=edit]')
  await setVal('#sandbox-cpus', '3')
  await click('aside [data-id=clients]')
  await click('#content [data-act=new]')
  a.equal(dialog.open, true)
  a.equal(dialog.querySelector('h1').textContent, 'Discard unsaved changes?')
  await click('dialog [data-act=close]')

  // Restricted mode review mentions shared local runtime image & offline filtered copy
  await click('[data-act=sandboxMode][data-id=restricted]')
  await click('[data-act=review]')
  a.equal(dialog.open, true)
  a.match(dialog.textContent, /offline/i)
  a.match(dialog.textContent, /shared local runtime image/i)
  a.match(dialog.textContent, /filtered copy/i)
  a.match(dialog.textContent, /discard/i)
  await click('dialog [data-act=close]')

  // Disposable mode review clearly states empty offline work directory (not filtered copy)
  await click('[data-act=sandboxMode][data-id=disposable]')
  await click('[data-act=review]')
  a.equal(dialog.open, true)
  a.match(dialog.textContent, /empty offline work directory/i)
  a.ok(!/filtered copy/i.test(dialog.textContent), 'Disposable review should not claim filtered copy')
  a.match(dialog.textContent, /discard/i)
})

test('Activity owner text checkpoint capture, review, confirmed single-file restore, forget, and XSS escaping', async () => {
  const xssPath = 'notes/<img src=x onerror=alert(1)>.txt'
  const { window } = parseHTML(fs.readFileSync('ui/index.html', 'utf8'))
  const doc = window.document
  const ipc = []
  const st = {
    folders: [{ id: 'f1', name: 'Docs <safe>' }, { id: 'f2', name: 'Src' }],
    clients: [],
    checkpoints: [{
      key: 'cp-1',
      workspace: 'Docs <safe>',
      name: 'Before edit',
      time: Date.now(),
      files: 5,
      skipped: 1
    }],
    paused: true,
    log: [],
    pending: [],
    local: 'http://127.0.0.1:47663',
    volumes: []
  }
  const api = {
    async invoke(cmd, p) {
      ipc.push({ cmd, p })
      if (cmd === 'checkpointCapture') {
        st.checkpoints.unshift({ key: 'cp-2', workspace: 'Src', name: 'Captured', time: Date.now(), files: 3, skipped: 0 })
        return { key: 'cp-2' }
      }
      if (cmd === 'checkpointReview') {
        return [{ path: xssPath, version: 'ver-123' }]
      }
      if (cmd === 'checkpointRestore') {
        return { restored: true }
      }
      if (cmd === 'checkpointForget') {
        st.checkpoints = st.checkpoints.filter(c => c.key !== p)
        return { forgotten: true }
      }
      return structuredClone(st)
    },
    onChange() {}
  }
  const dlg = doc.querySelector('dialog')
  dlg.open = false
  dlg.showModal = function () { this.open = true }
  dlg.close = function () { this.open = false }
  const nextTick = () => new Promise(r => setImmediate(r))
  const tap = async sel => { const el = doc.querySelector(sel); a.ok(el, sel); el.click(); await nextTick() }
  vm.runInContext(fs.readFileSync('ui/app.js', 'utf8'), vm.createContext({
    document: doc, window, api, setTimeout, clearTimeout,
    structuredClone, console, navigator: {}, Intl, URL
  }))
  await nextTick()

  await tap('aside [data-id=recovery]')
  a.ok(doc.querySelector('#checkpoints-panel'))
  a.match(doc.querySelector('#checkpoints-panel').textContent, /Before edit/)
  a.match(doc.querySelector('#checkpoints-panel').textContent, /5 files/)
  a.match(doc.querySelector('#checkpoints-panel').textContent, /1 skipped/)

  // Capture checkpoint for second folder
  const opts = [...doc.querySelectorAll('#checkpoint-folder option')]
  opts[0].selected = false
  opts[1].selected = true
  await tap('[data-act=checkpointCapture]')
  a.equal(ipc.find(e => e.cmd === 'checkpointCapture').p, 'f2')
  a.ok(ipc.filter(e => e.cmd === 'state').length >= 2, 'sync called after capture')

  // Review checkpoint -> shows escaped path (no raw <img> tag injected)
  await tap('[data-act=checkpointReview][data-id=cp-1]')
  a.equal(ipc.find(e => e.cmd === 'checkpointReview').p, 'cp-1')
  a.equal(dlg.open, true)
  a.equal(dlg.querySelector('img'), null, 'User path must be HTML-escaped')
  a.ok(dlg.textContent.includes(xssPath))

  // Click restore on one file -> opens explicit confirmation dialog first
  await tap('dialog [data-act=checkpointConfirm]')
  a.equal(ipc.some(e => e.cmd === 'checkpointRestore'), false, 'Must require confirmation before restore')
  a.equal(dlg.querySelector('img'), null, 'Confirmation dialog must escape user path')

  // Attempting restore without checking confirmation fails
  await tap('dialog [data-act=checkpointRestore]')
  a.equal(ipc.some(e => e.cmd === 'checkpointRestore'), false)

  // Checking confirmation restores the single file and calls sync
  dlg.querySelector('#confirmCheckpointRestore').checked = true
  await tap('dialog [data-act=checkpointRestore]')
  a.deepEqual(
    JSON.parse(JSON.stringify(ipc.find(e => e.cmd === 'checkpointRestore').p)),
    { key: 'cp-1', path: xssPath, version: 'ver-123' }
  )

  // Forget checkpoint and sync
  await tap('[data-act=checkpointForget][data-id=cp-1]')
  a.equal(ipc.find(e => e.cmd === 'checkpointForget').p, 'cp-1')
  a.equal(st.checkpoints.some(c => c.key === 'cp-1'), false)
})

test('approval warnings reflect r.environment sandbox policy for execute_command and terminal_start while preserving native warnings', async () => {
  const now = Date.now() + 60000
  const { document, tick, click } = bootApp({
    pending: [
      { key: 'k1', client: 'Bot', workspace: 'Proj', op: 'execute_command', command: 'npm test', cwd: '.', expires: now },
      { key: 'k2', client: 'Bot', workspace: 'Proj', op: 'execute_command', command: 'npm test', cwd: 'sub', environment: { mode: 'restricted', backend: 'docker' }, expires: now },
      { key: 'k3', client: 'Bot', workspace: 'Proj', op: 'execute_command', command: 'curl example.com', cwd: '.', environment: { mode: 'development', backend: 'podman' }, expires: now },
      { key: 'k4', client: 'Bot', workspace: 'Proj', op: 'terminal_start', details: { command: 'sh' }, environment: { mode: 'disposable', backend: 'bubblewrap' }, expires: now },
      { key: 'k5', client: 'Bot', workspace: 'Proj', op: 'terminal_start', details: { command: 'sh' }, environment: { mode: 'native' }, expires: now }
    ]
  })
  await tick()

  await click('aside [data-id=requests]')
  const cards = [...document.querySelectorAll('.approval')]
  a.equal(cards.length, 5)

  // Native execute_command preserves original warning
  a.match(cards[0].textContent, /This command can access files outside the workspace/)
  // Restricted execute_command explains offline filtered copy & discarded changes
  a.match(cards[1].textContent, /restricted/i)
  a.match(cards[1].textContent, /docker/i)
  a.match(cards[1].textContent, /offline/i)
  a.match(cards[1].textContent, /filtered copy/i)
  a.ok(!/access files outside the workspace/i.test(cards[1].textContent))
  // Development execute_command explains bridge network access & filtered copy
  a.match(cards[2].textContent, /development/i)
  a.match(cards[2].textContent, /podman/i)
  a.match(cards[2].textContent, /bridge network/i)
  // Disposable terminal_start explains empty offline work directory
  a.match(cards[3].textContent, /disposable/i)
  a.match(cards[3].textContent, /bubblewrap/i)
  a.match(cards[3].textContent, /empty/i)
  a.ok(!/OS user with access outside/i.test(cards[3].textContent))
  // Native terminal_start preserves original warning
  a.match(cards[4].textContent, /Runs as your OS user with access outside the workspace/)
})
