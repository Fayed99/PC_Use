'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const PAGE_SCRIPT = path.join(__dirname, '..', 'extension', 'page.js')

class FakeEvent {
  constructor(type, opts = {}) {
    this.type = type
    this.bubbles = Boolean(opts.bubbles)
  }
}

class FakeFile {
  constructor(parts, name, opts = {}) {
    const bufs = parts.map(p => (p instanceof Uint8Array ? Buffer.from(p) : Buffer.from(String(p))))
    this._buffer = Buffer.concat(bufs)
    this.name = name
    this.type = opts.type || ''
    this.size = this._buffer.length
  }
}

class FakeDataTransfer {
  constructor() {
    this._files = []
    this.items = {
      add: file => {
        this._files.push(file)
      },
    }
  }
  get files() {
    return this._files
  }
}

class FakeElement {
  constructor(tag, attrs = {}, props = {}) {
    this.tagName = tag.toUpperCase()
    this._attrs = {}
    for (const [k, v] of Object.entries(attrs)) {
      this._attrs[k.toLowerCase()] = String(v)
    }
    this.type = (props.type ?? this._attrs.type ?? '').toLowerCase()
    this.id = props.id ?? this._attrs.id ?? ''
    this.name = props.name ?? this._attrs.name ?? ''
    this.value = props.value ?? ''
    this.disabled = Boolean(props.disabled)
    this.readOnly = Boolean(props.readOnly)
    this.innerText = props.innerText ?? props.textContent ?? ''
    this.textContent = props.textContent ?? props.innerText ?? ''
    this.isContentEditable = Boolean(props.isContentEditable || this._attrs.contenteditable === 'true')
    this.form = props.form || null
    this.parentElement = props.parentElement || null
    this.files = null
    this.clicked = false
    this.submitted = false
    this.events = []
  }
  getAttribute(name) {
    const key = name.toLowerCase()
    return Object.prototype.hasOwnProperty.call(this._attrs, key) ? this._attrs[key] : null
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this._attrs, name.toLowerCase())
  }
  closest(sel) {
    let cur = this
    while (cur) {
      if (sel === 'a[href]' && cur.tagName === 'A' && cur.hasAttribute('href')) return cur
      if (sel === 'area[href]' && cur.tagName === 'AREA' && cur.hasAttribute('href')) return cur
      if (sel === 'form' && cur.tagName === 'FORM') return cur
      cur = cur.parentElement
    }
    return null
  }
  click() {
    this.clicked = true
  }
  submit() {
    this.submitted = true
  }
  requestSubmit() {
    this.submitted = true
  }
  dispatchEvent(ev) {
    this.events.push(ev.type)
    return true
  }
}

function loadPcUsePage(env = {}) {
  const code = fs.readFileSync(PAGE_SCRIPT, 'utf8')
  const urlStr = env.url || 'https://app.example.test/dashboard'
  const u = new URL(urlStr)

  const elementsBySelector = env.selectors || {}
  const allControls = env.controls || []
  const perfEntries = env.perfEntries || []

  const sandbox = {
    URL,
    Uint8Array,
    Error,
    TypeError,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Set,
    Map,
    Math,
    RegExp,
    Promise,
    Event: FakeEvent,
    File: FakeFile,
    DataTransfer: FakeDataTransfer,
    atob: str => Buffer.from(str, 'base64').toString('binary'),
    btoa: str => Buffer.from(str, 'binary').toString('base64'),
    location: {
      href: u.href,
      origin: u.origin,
      protocol: u.protocol,
    },
    document: {
      title: env.title ?? 'Demo App',
      body: {
        innerText: env.bodyText ?? 'Visible page content',
        textContent: env.bodyText ?? 'Visible page content',
      },
      querySelector: sel => {
        if (sel === ':::invalid') throw new Error('SyntaxError')
        return elementsBySelector[sel] || null
      },
      querySelectorAll: () => allControls,
    },
    performance: {
      getEntriesByType: type => (type === 'resource' ? perfEntries : []),
    },
    fetch: env.fetch || (async () => { throw new Error('fetch not mocked') }),
  }

  const rawFn = vm.runInNewContext(`${code}\npcUsePage`, sandbox)
  return async (expectedOrigin, args) => {
    const out = await rawFn(expectedOrigin, args)
    return JSON.parse(JSON.stringify(out))
  }
}

test('extension/page.js is self-contained without imports, exports, eval, or cookies', () => {
  const code = fs.readFileSync(PAGE_SCRIPT, 'utf8')
  a.doesNotMatch(code, /\b(?:require|module\.exports|export\s+|import\s+)\b/)
  a.doesNotMatch(code, /\b(?:eval|Function|document\.cookie)\b/)
  a.match(code, /^\s*async\s+function\s+pcUsePage\s*\(expectedOrigin,\s*args\)/)
})

test('rejects origin mismatch, non-http(s) protocols, and unsupported actions before interaction', async () => {
  const btn = new FakeElement('button', {}, { textContent: 'Go' })
  const fnWrongOrigin = loadPcUsePage({
    url: 'https://evil.example.test/page',
    selectors: { '#go': btn },
  })
  await a.rejects(
    fnWrongOrigin('https://app.example.test', { action: 'click', selector: '#go' }),
    /origin/i
  )
  a.equal(btn.clicked, false)

  const fnFileProto = loadPcUsePage({ url: 'file:///etc/passwd' })
  await a.rejects(fnFileProto('file://', { action: 'inspect' }), /http|origin|protocol/i)

  const fnOk = loadPcUsePage()
  await a.rejects(fnOk('https://app.example.test', { action: 'eval' }), /Unsupported action/i)
  await a.rejects(fnOk('https://app.example.test', { action: 'cookies' }), /Unsupported action/i)
})

test('inspect returns bounded visible text and controls without raw HTML, password fields, or input values', async () => {
  const userInput = new FakeElement('input', { type: 'text', id: 'user', name: 'username' }, { value: 'alice-secret-val' })
  const pwdInput = new FakeElement('input', { type: 'password', id: 'pwd', name: 'password' }, { value: 'hunter2' })
  const ccInput = new FakeElement('input', { type: 'text', autocomplete: 'cc-number', id: 'card' }, { value: '4111' })
  const submitBtn = new FakeElement('button', { id: 'save' }, { textContent: 'Save' })

  const fn = loadPcUsePage({
    title: 'Account',
    bodyText: 'Hello '.repeat(5000),
    controls: [userInput, pwdInput, ccInput, submitBtn],
  })

  const res = await fn('https://app.example.test', { action: 'inspect' })
  a.equal(res.title, 'Account')
  a.ok(res.text.length <= 16000)
  a.equal(res.truncated, true)
  a.equal(res.controls.length, 2)
  a.ok(res.controls.every(c => c.id !== 'pwd' && c.id !== 'card'))
  // No raw HTML or input values leaked
  const serialized = JSON.stringify(res)
  a.ok(!serialized.includes('alice-secret-val'))
  a.ok(!serialized.includes('hunter2'))
  a.ok(!serialized.includes('4111'))
})

test('click, fill, and submit enforce sensitive-field, file-input, and same-origin protections', async () => {
  const sameLink = new FakeElement('a', { href: '/settings' }, { textContent: 'Settings' })
  const crossLink = new FakeElement('a', { href: 'https://other.example.test/steal' }, { textContent: 'External' })
  const jsLink = new FakeElement('a', { href: 'javascript:alert(1)' }, { textContent: 'JS' })
  const textInput = new FakeElement('input', { type: 'text', id: 'search' })
  const pwdInput = new FakeElement('input', { type: 'password', id: 'pwd' })
  const cardInput = new FakeElement('input', { type: 'text', name: 'card_number', id: 'cc' })
  const fileInput = new FakeElement('input', { type: 'file', id: 'file' })
  const sameForm = new FakeElement('form', { action: '/save' })
  const crossForm = new FakeElement('form', { action: 'https://evil.example.test/collect' })

  const fn = loadPcUsePage({
    selectors: {
      '#same': sameLink,
      '#cross': crossLink,
      '#js': jsLink,
      '#search': textInput,
      '#pwd': pwdInput,
      '#cc': cardInput,
      '#file': fileInput,
      '#same-form': sameForm,
      '#cross-form': crossForm,
    },
  })

  a.deepEqual(await fn('https://app.example.test', { action: 'click', selector: '#same' }), { clicked: true, tag: 'a' })
  a.equal(sameLink.clicked, true)

  await a.rejects(fn('https://app.example.test', { action: 'click', selector: '#cross' }), /cross-origin/i)
  a.equal(crossLink.clicked, false)
  await a.rejects(fn('https://app.example.test', { action: 'click', selector: '#js' }), /cross-origin|unsupported/i)
  await a.rejects(fn('https://app.example.test', { action: 'click', selector: '#file' }), /file/i)

  a.deepEqual(
    await fn('https://app.example.test', { action: 'fill', selector: '#search', value: 'notes' }),
    { filled: true, tag: 'input', length: 5 }
  )
  a.equal(textInput.value, 'notes')
  a.deepEqual(textInput.events, ['input', 'change'])

  await a.rejects(fn('https://app.example.test', { action: 'fill', selector: '#pwd', value: 'x' }), /sensitive|password/i)
  await a.rejects(fn('https://app.example.test', { action: 'fill', selector: '#cc', value: '4111' }), /sensitive|payment/i)
  await a.rejects(fn('https://app.example.test', { action: 'fill', selector: '#file', value: '/etc/passwd' }), /file/i)

  a.deepEqual(await fn('https://app.example.test', { action: 'submit', selector: '#same-form' }), { submitted: true })
  a.equal(sameForm.submitted, true)
  await a.rejects(fn('https://app.example.test', { action: 'submit', selector: '#cross-form' }), /cross-origin/i)
  a.equal(crossForm.submitted, false)
})

test('network returns PerformanceResourceTiming metadata excluding query, hash, and userinfo', async () => {
  const fn = loadPcUsePage({
    perfEntries: [
      {
        name: 'https://user:pass@api.example.test/v1/items?token=secret#frag',
        initiatorType: 'fetch',
        duration: 42.5,
        transferSize: 1200,
        encodedBodySize: 900,
        decodedBodySize: 1500,
        responseStatus: 200,
      },
      {
        name: 'blob:https://app.example.test/1234',
        initiatorType: 'other',
        duration: 1,
      },
    ],
  })

  const res = await fn('https://app.example.test', { action: 'network' })
  a.equal(res.entries.length, 1)
  a.equal(res.entries[0].url, 'https://api.example.test/v1/items')
  a.equal(res.entries[0].initiatorType, 'fetch')
  a.equal(res.entries[0].responseStatus, 200)
  const serialized = JSON.stringify(res)
  a.ok(!serialized.includes('secret'))
  a.ok(!serialized.includes('pass'))
  a.ok(!serialized.includes('frag'))
})

test('upload populates file input via DataTransfer, rejects paths and >4MiB payloads', async () => {
  const fileInput = new FakeElement('input', { type: 'file', id: 'up' })
  const textInput = new FakeElement('input', { type: 'text', id: 'txt' })
  const fn = loadPcUsePage({ selectors: { '#up': fileInput, '#txt': textInput } })

  const payload = Buffer.from('hello file').toString('base64')
  const res = await fn('https://app.example.test', {
    action: 'upload',
    selector: '#up',
    filename: 'report.txt',
    data: payload,
  })
  a.deepEqual(res, { uploaded: true, filename: 'report.txt', size: 10 })
  a.equal(fileInput.files.length, 1)
  a.equal(fileInput.files[0].name, 'report.txt')
  a.equal(fileInput.files[0]._buffer.toString('utf8'), 'hello file')
  a.deepEqual(fileInput.events, ['input', 'change'])

  await a.rejects(
    fn('https://app.example.test', { action: 'upload', selector: '#up', filename: '../etc/passwd', data: payload }),
    /filename/i
  )
  await a.rejects(
    fn('https://app.example.test', { action: 'upload', selector: '#txt', filename: 'a.txt', data: payload }),
    /file input/i
  )
  const over4MiB = Buffer.alloc(4 * 1024 * 1024 + 1, 65).toString('base64')
  await a.rejects(
    fn('https://app.example.test', { action: 'upload', selector: '#up', filename: 'big.bin', data: over4MiB }),
    /4 MiB/i
  )
})

test('download fetches explicit same-origin <a href> with stream cap, no redirects, and no object URLs', async () => {
  const okLink = new FakeElement('a', { href: '/files/doc.txt', download: 'doc.txt' })
  const blobLink = new FakeElement('a', { href: 'blob:https://app.example.test/abc' })
  const crossLink = new FakeElement('a', { href: 'https://cdn.other.test/doc.txt' })
  const bigLink = new FakeElement('a', { href: '/files/huge.bin' })

  let fetchCalls = []
  let cancelled = false

  const makeStream = chunks => {
    let i = 0
    return {
      getReader: () => ({
        read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }),
        cancel: async () => { cancelled = true },
      }),
    }
  }

  const fn = loadPcUsePage({
    selectors: { '#ok': okLink, '#blob': blobLink, '#cross': crossLink, '#big': bigLink },
    fetch: async (url, opts) => {
      fetchCalls.push({ url, opts })
      if (url.endsWith('/huge.bin')) {
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: () => null },
          body: makeStream([new Uint8Array(3 * 1024 * 1024), new Uint8Array(2 * 1024 * 1024)]),
        }
      }
      return {
        ok: true,
        status: 200,
        redirected: false,
        url,
        headers: { get: () => null },
        body: makeStream([new Uint8Array(Buffer.from('part1-')), new Uint8Array(Buffer.from('part2'))]),
      }
    },
  })

  const res = await fn('https://app.example.test', { action: 'download', selector: '#ok' })
  a.deepEqual(res, { filename: 'doc.txt', data: Buffer.from('part1-part2').toString('base64') })
  a.equal(fetchCalls[0].opts.redirect, 'error')
  a.equal(fetchCalls[0].opts.credentials, 'same-origin')

  await a.rejects(fn('https://app.example.test', { action: 'download', selector: '#blob' }), /http|object|same-origin/i)
  await a.rejects(fn('https://app.example.test', { action: 'download', selector: '#cross' }), /same-origin/i)
  await a.rejects(fn('https://app.example.test', { action: 'download', selector: '#big' }), /4 MiB/i)
  a.equal(cancelled, true)
})
