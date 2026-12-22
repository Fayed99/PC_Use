'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const vm = require('node:vm')
const { parseHTML } = require('linkedom')
const { Browser } = require('../src/desktop/browser.cjs')

function createMockElectron(pages = {}) {
  let nextWcId = 100
  const sessions = new Map()
  const windows = []

  function makeSession(partition, opts) {
    const emitter = new EventEmitter()
    const handlers = {
      permissionRequest: null,
      permissionCheck: null,
      devicePermission: null,
      usbProtectedClasses: null,
      displayMedia: null,
      bluetoothPairing: null,
      beforeRequest: null,
      beforeSendHeaders: null,
      completed: null,
      errorOccurred: null
    }
    const cleared = { storage: 0, cache: 0, auth: 0 }
    const ses = {
      partition,
      opts,
      handlers,
      cleared,
      on: emitter.on.bind(emitter),
      emit: emitter.emit.bind(emitter),
      setPermissionRequestHandler(fn) { handlers.permissionRequest = fn },
      setPermissionCheckHandler(fn) { handlers.permissionCheck = fn },
      setDevicePermissionHandler(fn) { handlers.devicePermission = fn },
      setUSBProtectedClassesHandler(fn) { handlers.usbProtectedClasses = fn },
      setDisplayMediaRequestHandler(fn) { handlers.displayMedia = fn },
      setBluetoothPairingHandler(fn) { handlers.bluetoothPairing = fn },
      clearStorageData() { cleared.storage++; return Promise.resolve() },
      clearCache() { cleared.cache++; return Promise.resolve() },
      clearAuthCache() { cleared.auth++; return Promise.resolve() },
      webRequest: {
        onBeforeRequest(fn) { handlers.beforeRequest = fn },
        onBeforeSendHeaders(fn) { handlers.beforeSendHeaders = fn },
        onCompleted(fn) { handlers.completed = fn },
        onErrorOccurred(fn) { handlers.errorOccurred = fn }
      }
    }
    sessions.set(partition, ses)
    return ses
  }

  class MockBrowserWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.opts = opts
      this._destroyed = false
      this._url = ''
      this._title = ''
      this._loading = false
      this._dom = null
      this._windowOpenHandler = null

      const wc = new EventEmitter()
      wc.id = ++nextWcId
      wc.setWindowOpenHandler = fn => { this._windowOpenHandler = fn }
      wc.getURL = () => this._url
      wc.getTitle = () => this._title
      wc.isLoading = () => this._loading
      wc.loadURL = async url => {
        const page = typeof pages === 'function' ? pages(url) : pages[url]
        if (page && page.error) throw new Error(page.error)
        this._url = url
        const html = (page && page.html) || '<!doctype html><html><head><title>Default</title></head><body><p>OK</p></body></html>'
        const parsed = parseHTML(html)
        this._dom = parsed
        this._title = (page && page.title) || parsed.document.title || ''
      }
      wc.capturePage = async () => {
        const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
        return { toPNG: () => buf, getSize: () => ({ width: 1200, height: 800 }) }
      }
      wc.executeJavaScript = async code => {
        if (!this._dom) throw new Error('No document loaded')
        const { window, document, Event, MouseEvent, HTMLInputElement, HTMLTextAreaElement } = this._dom
        const ctx = vm.createContext({
          window,
          document,
          Event: Event || window.Event,
          MouseEvent: MouseEvent || window.MouseEvent || window.Event,
          HTMLInputElement: HTMLInputElement || window.HTMLInputElement,
          HTMLTextAreaElement: HTMLTextAreaElement || window.HTMLTextAreaElement,
          Error,
          Object,
          Array,
          String,
          Number,
          Boolean
        })
        return vm.runInContext(code, ctx)
      }

      this.webContents = wc
      windows.push(this)
    }

    isDestroyed() { return this._destroyed }
    destroy() {
      if (this._destroyed) return
      this._destroyed = true
      this.emit('closed')
    }
    close() { this.destroy() }
  }

  return {
    sessions,
    windows,
    electron: {
      BrowserWindow: MockBrowserWindow,
      session: {
        fromPartition(partition, opts) {
          return sessions.get(partition) || makeSession(partition, opts)
        }
      }
    }
  }
}

test('isolated in-memory partitions per owner, hardened BrowserWindow, and clear(owner) / clear()', async () => {
  const mock = createMockElectron()
  const browser = new Browser({ electron: mock.electron, settleMs: 0 })

  const tA1 = await browser.run('client-a', { action: 'open', url: 'http://localhost:3000/app' })
  const tA2 = await browser.run('client-a', { action: 'open', url: 'https://example.com/page' })
  const tB1 = await browser.run('client-b', { action: 'open', url: 'http://127.0.0.1:8080/' })

  a.equal(mock.windows.length, 3)
  const [wA1, wA2, wB1] = mock.windows

  // Visible window with hardened webPreferences
  for (const w of [wA1, wA2, wB1]) {
    a.equal(w.opts.show, true)
    const wp = w.opts.webPreferences
    a.equal(wp.nodeIntegration, false)
    a.equal(wp.nodeIntegrationInWorker, false)
    a.equal(wp.nodeIntegrationInSubFrames, false)
    a.equal(wp.contextIsolation, true)
    a.equal(wp.sandbox, true)
    a.equal(wp.webSecurity, true)
    a.equal(wp.allowRunningInsecureContent, false)
    a.equal(wp.webviewTag, false)
    a.equal(wp.plugins, false)
    a.equal(wp.navigateOnDragDrop, false)
    a.equal(wp.preload, undefined)
  }

  // Same owner shares one in-memory partition; different owners are isolated
  a.equal(wA1.opts.webPreferences.session, wA2.opts.webPreferences.session)
  a.notEqual(wA1.opts.webPreferences.session, wB1.opts.webPreferences.session)
  for (const [partition, ses] of mock.sessions) {
    a.ok(!partition.startsWith('persist:'), `Partition must be in-memory, got: ${partition}`)
    a.deepEqual(ses.opts, { cache: false })
  }

  // Cross-owner isolation
  const listA = await browser.run('client-a', { action: 'list' })
  const listB = await browser.run('client-b', { action: 'list' })
  a.deepEqual(listA.tabs.map(t => t.tab).sort(), [tA1.tab, tA2.tab].sort())
  a.deepEqual(listB.tabs.map(t => t.tab), [tB1.tab])
  await a.rejects(browser.run('client-b', { action: 'inspect', tab: tA1.tab }), /Tab not found/)
  await a.rejects(browser.run('client-b', { action: 'close', tab: tA1.tab }), /Tab not found/)
  await a.rejects(browser.run('client-a', { action: 'navigate', tab: tB1.tab, url: 'https://example.com' }), /Tab not found/)

  // clear(owner) closes only client-a tabs and clears its session
  const sesA = wA1.opts.webPreferences.session
  const sesB = wB1.opts.webPreferences.session
  browser.clear('client-a')
  a.equal(wA1.isDestroyed(), true)
  a.equal(wA2.isDestroyed(), true)
  a.equal(wB1.isDestroyed(), false)
  a.equal(sesA.cleared.storage, 1)
  a.equal(sesA.cleared.cache, 1)
  a.equal(sesA.cleared.auth, 1)
  a.equal(sesB.cleared.storage, 0)
  a.deepEqual((await browser.run('client-a', { action: 'list' })).tabs, [])
  a.equal((await browser.run('client-b', { action: 'list' })).tabs.length, 1)

  // Reopening for client-a gets a fresh in-memory partition
  await browser.run('client-a', { action: 'open', url: 'http://[::1]:5173/' })
  const wA3 = mock.windows[3]
  a.notEqual(wA3.opts.webPreferences.session.partition, sesA.partition)

  // clear() with no args closes all tabs for all owners
  browser.clear()
  a.equal(wB1.isDestroyed(), true)
  a.equal(wA3.isDestroyed(), true)
  a.equal(sesB.cleared.storage, 1)
  a.deepEqual((await browser.run('client-a', { action: 'list' })).tabs, [])
  a.deepEqual((await browser.run('client-b', { action: 'list' })).tabs, [])
})

test('denies permissions, popups, downloads, webviews, and non-http(s) URLs everywhere', async () => {
  const mock = createMockElectron()
  const browser = new Browser({ electron: mock.electron, settleMs: 0 })

  // Invalid schemes rejected before window creation
  const blocked = [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<h1>hi</h1>',
    'ftp://example.com/a',
    'chrome://settings',
    'devtools://devtools/bundled/inspector.html',
    'about:blank',
    'mailto:user@example.com',
    'ws://localhost:8080',
    'wss://example.com/socket',
    'not a url',
    ''
  ]
  for (const url of blocked) {
    await a.rejects(browser.run('sec', { action: 'open', url }), /http|URL/i, `Should reject ${url}`)
  }
  a.equal(mock.windows.length, 0)

  // Allowed http/https including localhost
  const tab = await browser.run('sec', { action: 'open', url: 'http://localhost:4000/test' })
  await browser.run('sec', { action: 'navigate', tab: tab.tab, url: 'https://example.org/ok' })
  const win = mock.windows[0]
  const ses = win.opts.webPreferences.session

  // Permissions denied
  let permResult = true
  ses.handlers.permissionRequest(win.webContents, 'media', allowed => { permResult = allowed })
  a.equal(permResult, false)
  a.equal(ses.handlers.permissionCheck(win.webContents, 'geolocation'), false)
  a.equal(ses.handlers.devicePermission({}), false)
  a.deepEqual(ses.handlers.usbProtectedClasses({}), [])
  let displayRes = null
  ses.handlers.displayMedia({}, r => { displayRes = r })
  a.deepEqual(displayRes, {})
  let btRes = null
  ses.handlers.bluetoothPairing({}, r => { btRes = r })
  a.deepEqual(btRes, { confirmed: false })

  // Popups denied
  a.deepEqual(win._windowOpenHandler({ url: 'https://example.com/popup' }), { action: 'deny' })

  // Downloads denied and cancelled
  let dlPrevented = false
  let dlCancelled = false
  ses.emit('will-download', { preventDefault() { dlPrevented = true } }, { cancel() { dlCancelled = true } })
  a.equal(dlPrevented, true)
  a.equal(dlCancelled, true)

  // Webview attachment denied
  let webviewPrevented = false
  win.webContents.emit('will-attach-webview', { preventDefault() { webviewPrevented = true } })
  a.equal(webviewPrevented, true)

  // Navigation / redirect / frame navigation guards
  for (const evt of ['will-navigate', 'will-redirect']) {
    let preventedBad = false
    win.webContents.emit(evt, { preventDefault() { preventedBad = true } }, 'file:///etc/hosts')
    a.equal(preventedBad, true, `${evt} should block file://`)

    let preventedGood = false
    win.webContents.emit(evt, { preventDefault() { preventedGood = true } }, 'http://localhost:8080/next')
    a.equal(preventedGood, false, `${evt} should allow http://localhost`)
  }

  let frameBlocked = false
  win.webContents.emit('will-frame-navigate', { url: 'javascript:alert(1)', preventDefault() { frameBlocked = true } })
  a.equal(frameBlocked, true)

  let frameAllowed = false
  win.webContents.emit('will-frame-navigate', { url: 'https://example.com/frame', preventDefault() { frameAllowed = true } })
  a.equal(frameAllowed, false)

  // webRequest.onBeforeRequest blocks non-http(s) and allows http/https including localhost
  let reqRes
  ses.handlers.beforeRequest({ id: 1, url: 'file:///etc/passwd', webContentsId: win.webContents.id }, r => { reqRes = r })
  a.deepEqual(reqRes, { cancel: true })
  ses.handlers.beforeRequest({ id: 2, url: 'ftp://files.example.com/a', webContentsId: win.webContents.id }, r => { reqRes = r })
  a.deepEqual(reqRes, { cancel: true })
  ses.handlers.beforeRequest({ id: 3, url: 'http://localhost:3000/api', webContentsId: win.webContents.id }, r => { reqRes = r })
  a.deepEqual(reqRes, {})

  browser.clear()
})

test('tabs lifecycle, limits, manual close pruning, failed open cleanup, and screenshot', async () => {
  const mock = createMockElectron({
    'http://localhost:3000/fail': { error: 'ERR_CONNECTION_REFUSED' }
  })
  const browser = new Browser({ electron: mock.electron, maxTabsPerOwner: 2, maxTotalTabs: 3, settleMs: 0 })

  // Failed open destroys orphan window
  await a.rejects(browser.run('u1', { action: 'open', url: 'http://localhost:3000/fail' }), /ERR_CONNECTION_REFUSED/)
  a.equal(mock.windows[0].isDestroyed(), true)
  a.deepEqual((await browser.run('u1', { action: 'list' })).tabs, [])

  // Open up to per-owner limit
  const t1 = await browser.run('u1', { action: 'open', url: 'http://localhost:3000/1' })
  const t2 = await browser.run('u1', { action: 'open', url: 'http://localhost:3000/2' })
  await a.rejects(browser.run('u1', { action: 'open', url: 'http://localhost:3000/3' }), /Maximum of 2/)

  // Screenshot returns PNG base64 and dimensions
  const shot = await browser.run('u1', { action: 'screenshot', tab: t1.tab })
  a.equal(shot.mimeType, 'image/png')
  a.equal(shot.width, 1200)
  a.equal(shot.height, 800)
  a.equal(shot.size, 10)
  a.equal(Buffer.from(shot.base64, 'base64')[1], 0x50) // 'P' in PNG header

  // User manually closes window -> pruned from list
  mock.windows[1].destroy()
  const listed = await browser.run('u1', { action: 'list' })
  a.deepEqual(listed.tabs.map(t => t.tab), [t2.tab])

  // Close remaining tab
  const closed = await browser.run('u1', { action: 'close', tab: t2.tab })
  a.deepEqual(closed, { closed: true, tab: t2.tab })
  a.deepEqual((await browser.run('u1', { action: 'list' })).tabs, [])
})

test('inspect, click, fill, submit against real DOM and blocks arbitrary JS / unsafe inputs', async () => {
  const html = `<!doctype html>
    <html>
      <head><title>Login Portal</title></head>
      <body>
        <h1>Sign In</h1>
        <form id="login-form" action="https://user:pw@localhost:3000/auth?token=secret123" method="post">
          <label for="email">Email</label>
          <input id="email" name="email" type="email" placeholder="you@example.com" />
          <input id="secret" name="password" type="password" value="already-set-pw" />
          <input id="avatar" name="avatar" type="file" />
          <input id="locked" name="locked" type="text" readonly />
          <select id="role" name="role">
            <option value="viewer">Viewer</option>
            <option value="editor">Editor</option>
          </select>
          <textarea id="bio" name="bio"></textarea>
          <a id="reset-link" href="/reset?api_key=mysecretkey&ok=1">Reset</a>
          <button id="go-btn" type="button">Continue</button>
          <button id="dead-btn" type="button" disabled>Disabled</button>
          <button id="submit-btn" type="submit">Submit</button>
        </form>
      </body>
    </html>`

  const mock = createMockElectron({ 'http://localhost:3000/login': { html } })
  const browser = new Browser({ electron: mock.electron, settleMs: 0 })
  const { tab } = await browser.run('agent', { action: 'open', url: 'http://localhost:3000/login' })

  const win = mock.windows[0]
  const doc = win._dom.document
  let clickedCount = 0
  let submittedCount = 0
  let inputEvents = 0
  doc.querySelector('#go-btn').addEventListener('click', () => { clickedCount++ })
  doc.querySelector('#email').addEventListener('input', () => { inputEvents++ })
  doc.querySelector('#login-form').requestSubmit = () => { submittedCount++ }

  // Inspect DOM: redacts password values, href secrets, and form action secrets
  const inspected = await browser.run('agent', { action: 'inspect', tab })
  a.equal(inspected.title, 'Login Portal')
  a.match(inspected.text, /Sign In/)
  const pwEl = inspected.elements.find(e => e.id === 'secret')
  a.equal(pwEl.value, '[REDACTED]')
  const resetLink = inspected.elements.find(e => e.id === 'reset-link')
  a.equal(resetLink.href, '/reset?api_key=[REDACTED]&ok=1')
  a.equal(inspected.forms.length, 1)
  a.equal(inspected.forms[0].action, 'https://[REDACTED]@localhost:3000/auth?token=[REDACTED]')
  a.equal(inspected.forms[0].method, 'POST')

  // Scoped inspect
  const scoped = await browser.run('agent', { action: 'inspect', tab, selector: '#login-form' })
  a.equal(scoped.forms.length, 1)
  await a.rejects(browser.run('agent', { action: 'inspect', tab, selector: '#missing' }), /not found/i)

  // Click works and rejects disabled / missing
  const clicked = await browser.run('agent', { action: 'click', tab, selector: '#go-btn' })
  a.equal(clicked.clicked, true)
  a.equal(clicked.tag, 'button')
  a.equal(clickedCount, 1)
  await a.rejects(browser.run('agent', { action: 'click', tab, selector: '#dead-btn' }), /disabled/i)
  await a.rejects(browser.run('agent', { action: 'click', tab, selector: '#nope' }), /not found/i)

  // Fill works for input, password (does not echo value), textarea, select; blocks file/readonly/non-fillable
  const filledEmail = await browser.run('agent', { action: 'fill', tab, selector: '#email', value: 'alice@example.com' })
  a.equal(filledEmail.filled, true)
  a.equal(filledEmail.length, 'alice@example.com'.length)
  a.equal(filledEmail.value, undefined)
  a.equal(doc.querySelector('#email').value, 'alice@example.com')
  a.equal(inputEvents, 1)

  const filledPw = await browser.run('agent', { action: 'fill', tab, selector: '#secret', value: 'top-secret-pw' })
  a.equal(filledPw.filled, true)
  a.equal(filledPw.value, undefined)
  a.equal(doc.querySelector('#secret').value, 'top-secret-pw')

  await browser.run('agent', { action: 'fill', tab, selector: '#bio', value: 'Hello world' })
  a.equal(doc.querySelector('#bio').value, 'Hello world')

  await browser.run('agent', { action: 'fill', tab, selector: '#role', value: 'editor' })
  a.equal(doc.querySelector('#role').value, 'editor')
  await a.rejects(browser.run('agent', { action: 'fill', tab, selector: '#role', value: 'admin' }), /Option value not found/)

  await a.rejects(browser.run('agent', { action: 'fill', tab, selector: '#avatar', value: '/etc/passwd' }), /File inputs/)
  await a.rejects(browser.run('agent', { action: 'fill', tab, selector: '#locked', value: 'x' }), /not editable/)
  await a.rejects(browser.run('agent', { action: 'fill', tab, selector: 'h1', value: 'x' }), /not fillable/)

  // Submit works with default form, form selector, and child element selector
  const sub1 = await browser.run('agent', { action: 'submit', tab })
  a.equal(sub1.submitted, true)
  a.equal(sub1.action, 'https://[REDACTED]@localhost:3000/auth?token=[REDACTED]')
  await browser.run('agent', { action: 'submit', tab, selector: '#email' })
  a.equal(submittedCount, 2)

  // No arbitrary JS from caller: unsupported actions rejected & selector/value payloads cannot break out
  await a.rejects(browser.run('agent', { action: 'eval', tab, value: '1+1' }), /Unsupported/)
  await a.rejects(browser.run('agent', { action: 'execute', tab, selector: 'body' }), /Unsupported/)
  const injection = '"); globalThis.__INJECTED = true; ("'
  await browser.run('agent', { action: 'fill', tab, selector: '#bio', value: injection })
  a.equal(doc.querySelector('#bio').value, injection)
  a.equal(globalThis.__INJECTED, undefined)
  await a.rejects(browser.run('agent', { action: 'click', tab, selector: injection }), /Invalid CSS selector|not found/i)
  a.equal(globalThis.__INJECTED, undefined)

  browser.clear()
})

test('console and network summaries redact credentials and bound buffer size', async () => {
  const mock = createMockElectron()
  const browser = new Browser({ electron: mock.electron, maxConsole: 10, maxNetwork: 10, settleMs: 0 })

  const t1 = await browser.run('obs', { action: 'open', url: 'https://alice:hunter2@example.com/dash?access_token=tok999#id_token=jwt888' })
  const t2 = await browser.run('obs', { action: 'open', url: 'http://localhost:3000/other' })

  // Tab info itself redacts URL credentials
  a.equal(t1.url, 'https://[REDACTED]@example.com/dash?access_token=[REDACTED]#id_token=[REDACTED]')

  const w1 = mock.windows[0]
  const w2 = mock.windows[1]
  const ses = w1.opts.webPreferences.session

  // Emit modern Electron 45 console-message event object and legacy signature
  w1.webContents.emit('console-message', {
    level: 'error',
    message: 'Auth failed: Authorization: Bearer superSecretBearer123 for https://bob:pw123@api.example.com/v1?api_key=k999',
    lineNumber: 42,
    sourceId: 'https://bob:pw123@example.com/app.js?token=abc123'
  })
  w1.webContents.emit(
    'console-message',
    {},
    2,
    'Leaked {"password":"my-password","token":"ghp_1234567890abcdefghijklmno"} jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    9,
    'https://example.com/bundle.js'
  )

  const con = await browser.run('obs', { action: 'console', tab: t1.tab })
  a.equal(con.total, 2)
  a.equal(con.truncated, false)
  a.equal(con.entries.length, 2)
  a.equal(con.entries[0].level, 'error')
  a.equal(con.entries[0].line, 42)
  a.equal(con.entries[0].source, 'https://[REDACTED]@example.com/app.js?token=[REDACTED]')
  for (const secret of ['superSecretBearer123', 'pw123', 'k999', 'abc123', 'my-password', 'ghp_1234567890abcdefghijklmno', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c']) {
    a.ok(!JSON.stringify(con).includes(secret), `Console leaked secret: ${secret}`)
  }

  // Ring buffer truncation for console
  for (let i = 0; i < 12; i++) {
    w1.webContents.emit('console-message', { level: 'info', message: `msg-${i}`, lineNumber: i, sourceId: '' })
  }
  const conBounded = await browser.run('obs', { action: 'console', tab: t1.tab })
  a.equal(conBounded.total, 14)
  a.equal(conBounded.truncated, true)
  a.equal(conBounded.entries.length, 10)

  // Network summary per tab with header & URL credential redaction
  const emitReq = (wcId, id, method, url, resourceType, reqHeaders, status, resHeaders, error) => {
    ses.handlers.beforeRequest({ id, method, url, resourceType, webContentsId: wcId }, () => {})
    if (reqHeaders) ses.handlers.beforeSendHeaders({ id, requestHeaders: reqHeaders, webContentsId: wcId }, () => {})
    if (error) {
      ses.handlers.errorOccurred({ id, method, url, resourceType, error, webContentsId: wcId })
    } else {
      ses.handlers.completed({ id, method, url, resourceType, statusCode: status, responseHeaders: resHeaders, webContentsId: wcId })
    }
  }

  emitReq(
    w1.webContents.id, 1, 'POST',
    'https://u:p@api.example.com/login?client_secret=s3cr3t&ok=yes',
    'xhr',
    { Authorization: 'Bearer topsecret', Cookie: 'sid=xyz', 'X-API-Key': 'key123', Accept: 'application/json' },
    200,
    { 'Set-Cookie': ['session=secretcookie; HttpOnly'], 'Content-Type': ['application/json'] }
  )
  emitReq(
    w1.webContents.id, 2, 'GET',
    'http://localhost:3000/missing?token=tokfail',
    'fetch',
    null,
    0,
    null,
    'net::ERR_CONNECTION_REFUSED'
  )
  // Different tab's traffic must not appear in t1's network summary
  emitReq(w2.webContents.id, 3, 'GET', 'http://localhost:3000/other-tab', 'document', null, 200, null)

  const net1 = await browser.run('obs', { action: 'network', tab: t1.tab })
  a.equal(net1.summary.total, 2)
  a.equal(net1.summary.completed, 1)
  a.equal(net1.summary.failed, 1)
  a.deepEqual(net1.summary.byStatus, { '2xx': 1 })
  a.deepEqual(net1.summary.byType, { xhr: 1, fetch: 1 })
  a.equal(net1.requests.length, 2)
  a.equal(net1.requests[0].url, 'https://[REDACTED]@api.example.com/login?client_secret=[REDACTED]&ok=yes')
  a.deepEqual(net1.requests[0].redactedHeaders, ['authorization', 'cookie', 'set-cookie', 'x-api-key'])
  a.equal(net1.requests[1].url, 'http://localhost:3000/missing?token=[REDACTED]')
  a.equal(net1.requests[1].ok, false)

  const serializedNet = JSON.stringify(net1)
  for (const secret of ['u:p', 's3cr3t', 'topsecret', 'sid=xyz', 'key123', 'secretcookie', 'tokfail', 'other-tab']) {
    a.ok(!serializedNet.includes(secret), `Network summary leaked: ${secret}`)
  }

  const net2 = await browser.run('obs', { action: 'network', tab: t2.tab })
  a.equal(net2.summary.total, 1)
  a.equal(net2.requests[0].url, 'http://localhost:3000/other-tab')

  browser.clear()
})

test('validates owner and arguments strictly', async () => {
  const mock = createMockElectron()
  const browser = new Browser({ electron: mock.electron, settleMs: 0 })

  for (const badOwner of ['', '   ', null, undefined, 123, 'x'.repeat(300)]) {
    await a.rejects(browser.run(badOwner, { action: 'list' }), /Invalid owner/)
  }
  await a.rejects(browser.run('ok', null), /arguments/)
  await a.rejects(browser.run('ok', { action: 'unknown' }), /Unsupported/)
  await a.rejects(browser.run('ok', { action: 'click', tab: 'missing', selector: 'button' }), /Tab not found/)
  await a.rejects(browser.run('ok', { action: 'fill', tab: 'missing', selector: '', value: 'a' }), /selector/i)
  await a.rejects(browser.run('ok', { action: 'fill', tab: 'missing', selector: 'input', value: 123 }), /string value/i)
})

test('console messages containing credentials hide the entire message',async()=>{
 const mock=createMockElectron()
 const browser=new Browser({electron:mock.electron,settleMs:0})
 const tab=await browser.run('private',{action:'open',url:'https://example.org'})
 const wc=mock.windows[0].webContents
 wc.emit('console-message',{level:'info',message:'Cookie: first=fake-one; second=fake-two',lineNumber:1,sourceId:''})
 const result=await browser.run('private',{action:'console',tab:tab.tab})
 a.equal(result.entries[0].message,'[REDACTED]')
})
