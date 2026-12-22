'use strict'
const {hasCredential}=require('../core/credential-guard.cjs')
const crypto = require('node:crypto')

const ACTIONS = new Set([
  'list', 'open', 'close', 'navigate', 'screenshot',
  'inspect', 'click', 'fill', 'submit', 'console', 'network'
])

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])
const MAX_URL_LEN = 4096
const MAX_SELECTOR_LEN = 512
const MAX_VALUE_LEN = 65536
const MAX_CONSOLE_MSG_LEN = 2000

const SENSITIVE_KEY_RX = /(?:^|[_-])(pass(?:word|wd)?|pwd|secret|token|api[_-]?key|auth(?:orization)?|credential|jwt|bearer|cookie|session(?:[_-]?id)?|sid|sig(?:nature)?|private[_-]?key|csrf|xsrf|code|key)$/i
const SENSITIVE_HEADER_RX = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token|x-refresh-token|x-csrf-token|x-xsrf-token|x-secret|x-session-token)$/i
const INLINE_URL_RX = /\bhttps?:\/\/[^\s"'<>)\]]+/gi
const AUTH_SCHEME_RX = /\b(Bearer|Basic|Digest|Token)\s+[A-Za-z0-9\-._~+/]+=*/gi
const JWT_RX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const PROVIDER_TOKEN_RX = /\b(?:sk-[A-Za-z0-9_-]{16,}|(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g
const KV_SECRET_RX = /(\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|session[_-]?id|authorization|cookie|set-cookie|token)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi

function jsonLiteral(value) {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

function isAllowedUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_URL_LEN) return false
  try {
    const u = new URL(raw)
    return ALLOWED_PROTOCOLS.has(u.protocol) && Boolean(u.hostname)
  } catch {
    return false
  }
}

function validateUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_URL_LEN) {
    throw new Error('Provide an http or https URL up to 4096 characters.')
  }
  let parsed
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new Error('Invalid URL. Only http and https URLs are allowed.')
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) {
    throw new Error('Only http and https URLs are allowed.')
  }
  return parsed.href
}

function validateOwner(owner) {
  if (typeof owner !== 'string' || !owner.trim() || owner.length > 256) {
    throw new Error('Invalid owner identifier.')
  }
  return owner
}

function validateSelector(selector, required = true) {
  if (selector === undefined || selector === null || selector === '') {
    if (!required) return null
    throw new Error('Provide a CSS selector.')
  }
  if (typeof selector !== 'string' || !selector.trim() || selector.length > MAX_SELECTOR_LEN) {
    throw new Error('Provide a CSS selector up to 512 characters.')
  }
  return selector.trim()
}

function validateValue(value) {
  if (typeof value !== 'string' || value.length > MAX_VALUE_LEN) {
    throw new Error('Provide a string value up to 65536 characters.')
  }
  return value
}

function redactParamString(str) {
  if (!str) return str
  return str.split('&').map(part => {
    const eq = part.indexOf('=')
    if (eq === -1) return part
    const key = part.slice(0, eq)
    let decodedKey = key
    try { decodedKey = decodeURIComponent(key) } catch {}
    if (SENSITIVE_KEY_RX.test(decodedKey)) return key + '=[REDACTED]'
    return part
  }).join('&')
}

function redactUrl(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  const isRelative = raw.startsWith('/') || raw.startsWith('?') || raw.startsWith('#')
  let u
  try {
    u = isRelative ? new URL(raw, 'http://relative.invalid') : new URL(raw)
  } catch {
    return '[invalid URL]'
  }
  let query = ''
  if (u.search) {
    const rawQuery = u.search.slice(1)
    query = '?' + redactParamString(rawQuery)
  }
  let hash = ''
  if (u.hash) {
    const rawHash = u.hash.slice(1)
    if (rawHash.includes('=')) hash = '#' + redactParamString(rawHash)
    else hash = '#' + (rawHash.includes('://') ? '[REDACTED]' : redactText(rawHash))
  }
  if (isRelative) {
    if (raw.startsWith('#')) return hash
    if (raw.startsWith('?')) return query + hash
    return u.pathname + query + hash
  }
  const hasCreds = Boolean(u.username || u.password)
  const origin = `${u.protocol}//${hasCreds ? '[REDACTED]@' : ''}${u.host}`
  return origin + u.pathname + query + hash
}

function redactText(text) {
  if (typeof text !== 'string' || !text) return ''
  if (hasCredential(text)) return '[REDACTED]'
  let out = text.replace(INLINE_URL_RX, match => redactUrl(match))
  out = out.replace(AUTH_SCHEME_RX, '$1 [REDACTED]')
  out = out.replace(JWT_RX, '[REDACTED]')
  out = out.replace(PROVIDER_TOKEN_RX, '[REDACTED]')
  out = out.replace(KV_SECRET_RX, '$1[REDACTED]')
  if (out.length > MAX_CONSOLE_MSG_LEN) out = out.slice(0, MAX_CONSOLE_MSG_LEN) + '…'
  return out
}

function normalizeConsoleLevel(level) {
  if (typeof level === 'number') {
    return (['debug', 'info', 'warning', 'error'])[level] || 'info'
  }
  const s = String(level || 'info').toLowerCase()
  if (s === 'warn') return 'warning'
  if (s === 'verbose' || s === 'log') return s === 'log' ? 'info' : 'debug'
  return ['debug', 'info', 'warning', 'error'].includes(s) ? s : 'info'
}

function buildInspectScript(selector) {
  return `(() => {
    const sel = ${jsonLiteral(selector)};
    let root;
    if (sel) {
      try { root = document.querySelector(sel); }
      catch { throw new Error('Invalid CSS selector.'); }
      if (!root) throw new Error('Element not found for selector: ' + sel);
    } else {
      root = document.body || document.documentElement;
      if (!root) throw new Error('Document has no inspectable root.');
    }
    const MAX_TEXT = 8000;
    const MAX_ELEMENTS = 100;
    const MAX_FORMS = 20;
    const rawText = String((root.innerText !== undefined ? root.innerText : root.textContent) || '')
      .replace(/\\s+/g, ' ').trim();
    const textTruncated = rawText.length > MAX_TEXT;
    const text = textTruncated ? rawText.slice(0, MAX_TEXT) : rawText;

    function cssEscape(str) {
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(str);
      return String(str).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
    }

    function selectorFor(el) {
      if (el.id) return '#' + cssEscape(el.id);
      const tag = el.tagName.toLowerCase();
      const name = el.getAttribute && el.getAttribute('name');
      if (name) {
        const candidate = tag + '[name="' + String(name).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') + '"]';
        try { if (document.querySelectorAll(candidate).length === 1) return candidate; } catch {}
      }
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 6) {
        const curTag = cur.tagName.toLowerCase();
        if (cur.id) { parts.unshift('#' + cssEscape(cur.id)); break; }
        let idx = 1;
        let sib = cur.previousElementSibling;
        while (sib) { if (sib.tagName === cur.tagName) idx++; sib = sib.previousElementSibling; }
        parts.unshift(curTag + ':nth-of-type(' + idx + ')');
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    }

    const query = 'a,button,input,textarea,select,form,h1,h2,h3,h4,h5,h6,label,[role="button"],[role="link"],[role="textbox"],[contenteditable="true"]';
    const found = Array.from(root.querySelectorAll(query));
    const elementsTruncated = found.length > MAX_ELEMENTS;
    const elements = found.slice(0, MAX_ELEMENTS).map(el => {
      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? String(el.getAttribute('type') || 'text').toLowerCase() : undefined;
      const item = {
        tag,
        selector: selectorFor(el)
      };
      if (type) item.type = type;
      if (el.id) item.id = el.id;
      const name = el.getAttribute('name');
      if (name) item.name = name;
      const role = el.getAttribute('role');
      if (role) item.role = role;
      const aria = el.getAttribute('aria-label');
      if (aria) item.ariaLabel = aria.slice(0, 200);
      const placeholder = el.getAttribute('placeholder');
      if (placeholder) item.placeholder = placeholder.slice(0, 200);
      const href = el.getAttribute('href');
      if (href) item.href = href.slice(0, 512);
      if (el.disabled || el.hasAttribute('disabled')) item.disabled = true;
      if (tag === 'input' && (type === 'checkbox' || type === 'radio')) item.checked = Boolean(el.checked);
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (type === 'password') {
          if (el.value) item.value = '[REDACTED]';
        } else if (el.value !== undefined && el.value !== '') {
          item.value = String(el.value).slice(0, 200);
        }
      }
      const labelText = String((el.innerText !== undefined ? el.innerText : el.textContent) || '')
        .replace(/\\s+/g, ' ').trim();
      if (labelText) item.text = labelText.slice(0, 200);
      return item;
    });

    const formEls = Array.from(root.querySelectorAll('form'));
    if (root.tagName && root.tagName.toLowerCase() === 'form') formEls.unshift(root);
    const forms = formEls.slice(0, MAX_FORMS).map(f => ({
      selector: selectorFor(f),
      id: f.id || undefined,
      name: f.getAttribute('name') || undefined,
      action: f.getAttribute('action') || undefined,
      method: String(f.getAttribute('method') || 'get').toUpperCase(),
      fields: f.querySelectorAll('input,textarea,select').length
    }));

    return {
      title: String(document.title || ''),
      text,
      elements,
      forms,
      truncated: textTruncated || elementsTruncated || formEls.length > MAX_FORMS
    };
  })()`
}

function buildClickScript(selector) {
  return `(() => {
    const sel = ${jsonLiteral(selector)};
    let el;
    try { el = document.querySelector(sel); }
    catch { throw new Error('Invalid CSS selector.'); }
    if (!el) throw new Error('Element not found for selector: ' + sel);
    if (el.disabled || (el.hasAttribute && el.hasAttribute('disabled'))) throw new Error('Element is disabled.');
    if (typeof el.scrollIntoView === 'function') {
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    }
    if (typeof el.focus === 'function') {
      try { el.focus(); } catch {}
    }
    if (typeof el.click === 'function') {
      el.click();
    } else {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    }
    const text = String((el.innerText !== undefined ? el.innerText : el.textContent) || '')
      .replace(/\\s+/g, ' ').trim().slice(0, 200);
    return { tag: el.tagName.toLowerCase(), text };
  })()`
}

function buildFillScript(selector, value) {
  return `(() => {
    const sel = ${jsonLiteral(selector)};
    const val = ${jsonLiteral(value)};
    let el;
    try { el = document.querySelector(sel); }
    catch { throw new Error('Invalid CSS selector.'); }
    if (!el) throw new Error('Element not found for selector: ' + sel);
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? String(el.getAttribute('type') || 'text').toLowerCase() : undefined;
    if (tag === 'input' && type === 'file') throw new Error('File inputs cannot be filled.');
    if (el.disabled || el.readOnly || (el.hasAttribute && (el.hasAttribute('disabled') || el.hasAttribute('readonly')))) {
      throw new Error('Element is not editable.');
    }
    const editable = tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable || el.getAttribute('contenteditable') === 'true';
    if (!editable) throw new Error('Element is not fillable: ' + tag);
    if (typeof el.scrollIntoView === 'function') {
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    }
    if (typeof el.focus === 'function') {
      try { el.focus(); } catch {}
    }
    if (tag === 'select') {
      const opts = Array.from(el.options && el.options.length ? el.options : el.querySelectorAll('option'));
      const match = opts.find(o => (o.value !== undefined ? o.value : (o.getAttribute('value') ?? o.textContent)) === val);
      if (opts.length && !match) {
        throw new Error('Option value not found in select element.');
      }
      for (const o of opts) o.selected = (o === match);
      try { el.value = val; } catch {}
    } else if (tag === 'input' || tag === 'textarea') {
      const proto = tag === 'textarea'
        ? (typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null)
        : (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null);
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
    } else {
      el.textContent = val;
    }
    if (typeof Event === 'function') {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { tag, type };
  })()`
}

function buildSubmitScript(selector) {
  return `(() => {
    const sel = ${jsonLiteral(selector)};
    let target;
    if (sel) {
      try { target = document.querySelector(sel); }
      catch { throw new Error('Invalid CSS selector.'); }
      if (!target) throw new Error('Element not found for selector: ' + sel);
    } else {
      target = document.querySelector('form');
      if (!target) throw new Error('No form found on page.');
    }
    const form = target.tagName.toLowerCase() === 'form'
      ? target
      : (target.form || (typeof target.closest === 'function' ? target.closest('form') : null));
    if (!form) throw new Error('No form associated with selector.');
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else if (typeof form.submit === 'function') {
      form.submit();
    } else {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
    return { id: form.id || undefined, action: form.getAttribute('action') || undefined };
  })()`
}

class Browser {
  constructor(options = {}) {
    this._electron = options.electron || null
    this._instanceId = crypto.randomBytes(6).toString('hex')
    this._owners = new Map()
    this._maxTabsPerOwner = Math.max(1, Number(options.maxTabsPerOwner) || 8)
    this._maxTotalTabs = Math.max(1, Number(options.maxTotalTabs) || 24)
    this._maxConsole = Math.max(10, Number(options.maxConsole) || 200)
    this._maxNetwork = Math.max(10, Number(options.maxNetwork) || 200)
    this._navTimeoutMs = Math.max(1000, Number(options.navTimeoutMs) || 20000)
    this._width = Math.max(320, Number(options.width) || 1200)
    this._height = Math.max(240, Number(options.height) || 800)
    this._settleMs = options.settleMs !== undefined ? Math.max(0, Number(options.settleMs)) : 150
    this._epoch = 0
  }

  _api() {
    if (!this._electron) this._electron = require('electron')
    if (!this._electron || !this._electron.BrowserWindow || !this._electron.session) {
      throw new Error('Electron BrowserWindow is unavailable.')
    }
    return this._electron
  }

  _totalTabs() {
    let n = 0
    for (const st of this._owners.values()) {
      this._pruneOwner(st)
      n += st.tabs.size
    }
    return n
  }

  _pruneOwner(st) {
    for (const [id, tab] of st.tabs) {
      if (!tab.win || tab.win.isDestroyed()) {
        st.tabs.delete(id)
        if (tab.wcId !== undefined) st.byWcId.delete(tab.wcId)
      }
    }
  }

  _ensureOwner(owner) {
    let st = this._owners.get(owner)
    if (st) {
      this._pruneOwner(st)
      return st
    }
    const { session } = this._api()
    const hash = crypto.createHash('sha256').update(owner).digest('hex').slice(0, 24)
    const gen = ++this._epoch
    // In-memory partition (no "persist:" prefix), isolated per owner and cleared on reset.
    const partition = `pcuse-${this._instanceId}-${hash}-${gen}`
    const ses = session.fromPartition(partition, { cache: false })

    this._hardenSession(ses)

    st = {
      owner,
      partition,
      session: ses,
      tabs: new Map(),
      byWcId: new Map(),
      inFlight: new Map()
    }

    this._attachNetworkHooks(st)
    this._owners.set(owner, st)
    return st
  }

  _hardenSession(ses) {
    // Deny all web permissions (camera, mic, geolocation, notifications, clipboard, etc.)
    if (typeof ses.setPermissionRequestHandler === 'function') {
      ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    }
    if (typeof ses.setPermissionCheckHandler === 'function') {
      ses.setPermissionCheckHandler(() => false)
    }
    if (typeof ses.setDevicePermissionHandler === 'function') {
      ses.setDevicePermissionHandler(() => false)
    }
    if (typeof ses.setUSBProtectedClassesHandler === 'function') {
      ses.setUSBProtectedClassesHandler(() => [])
    }
    if (typeof ses.setDisplayMediaRequestHandler === 'function') {
      ses.setDisplayMediaRequestHandler((_req, callback) => callback({}))
    }
    if (typeof ses.setBluetoothPairingHandler === 'function') {
      ses.setBluetoothPairingHandler((_details, callback) => callback({ confirmed: false }))
    }

    // Deny all downloads
    if (typeof ses.on === 'function') {
      ses.on('will-download', (event, item) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        try { if (item && typeof item.cancel === 'function') item.cancel() } catch {}
      })
    }
  }

  _attachNetworkHooks(st) {
    const wr = st.session && st.session.webRequest
    if (!wr) return

    const recordEvent = (tab, entry) => {
      tab.networkTotal++
      if (tab.network.length >= this._maxNetwork) {
        tab.network.shift()
        tab.networkTruncated = true
      }
      tab.network.push(entry)
    }

    if (typeof wr.onBeforeRequest === 'function') {
      wr.onBeforeRequest((details, callback) => {
        const url = details && details.url ? String(details.url) : ''
        if (!isAllowedUrl(url)) {
          callback({ cancel: true })
          return
        }
        const tab = st.byWcId.get(details.webContentsId)
        if (tab && details.id !== undefined) {
          st.inFlight.set(details.id, {
            tab,
            method: String(details.method || 'GET').toUpperCase(),
            url: redactUrl(url),
            resourceType: String(details.resourceType || 'other'),
            startedAt: Date.now(),
            redactedHeaders: new Set()
          })
          // Prevent unbounded inFlight map growth
          if (st.inFlight.size > 1000) {
            const oldest = st.inFlight.keys().next().value
            st.inFlight.delete(oldest)
          }
        }
        callback({})
      })
    }

    if (typeof wr.onBeforeSendHeaders === 'function') {
      wr.onBeforeSendHeaders((details, callback) => {
        const req = details && st.inFlight.get(details.id)
        if (req && details.requestHeaders && typeof details.requestHeaders === 'object') {
          for (const key of Object.keys(details.requestHeaders)) {
            if (SENSITIVE_HEADER_RX.test(key)) req.redactedHeaders.add(key.toLowerCase())
          }
        }
        callback({})
      })
    }

    if (typeof wr.onCompleted === 'function') {
      wr.onCompleted(details => {
        const req = details && st.inFlight.get(details.id)
        if (req) st.inFlight.delete(details.id)
        const tab = (req && req.tab) || (details && st.byWcId.get(details.webContentsId))
        if (!tab) return
        const redacted = req ? new Set(req.redactedHeaders) : new Set()
        if (details && details.responseHeaders && typeof details.responseHeaders === 'object') {
          for (const key of Object.keys(details.responseHeaders)) {
            if (SENSITIVE_HEADER_RX.test(key)) redacted.add(key.toLowerCase())
          }
        }
        const status = Number(details && details.statusCode) || 0
        const entry = {
          method: req ? req.method : String((details && details.method) || 'GET').toUpperCase(),
          url: req ? req.url : redactUrl(details && details.url ? String(details.url) : ''),
          resourceType: req ? req.resourceType : String((details && details.resourceType) || 'other'),
          status,
          ok: status >= 200 && status < 400,
          timestamp: Date.now(),
          durationMs: req ? Math.max(0, Date.now() - req.startedAt) : 0
        }
        if (redacted.size) entry.redactedHeaders = [...redacted].sort()
        recordEvent(tab, entry)
      })
    }

    if (typeof wr.onErrorOccurred === 'function') {
      wr.onErrorOccurred(details => {
        const req = details && st.inFlight.get(details.id)
        if (req) st.inFlight.delete(details.id)
        const tab = (req && req.tab) || (details && st.byWcId.get(details.webContentsId))
        if (!tab) return
        const entry = {
          method: req ? req.method : String((details && details.method) || 'GET').toUpperCase(),
          url: req ? req.url : redactUrl(details && details.url ? String(details.url) : ''),
          resourceType: req ? req.resourceType : String((details && details.resourceType) || 'other'),
          status: 0,
          ok: false,
          error: redactText(String((details && details.error) || 'Network error')),
          timestamp: Date.now(),
          durationMs: req ? Math.max(0, Date.now() - req.startedAt) : 0
        }
        if (req && req.redactedHeaders.size) entry.redactedHeaders = [...req.redactedHeaders].sort()
        recordEvent(tab, entry)
      })
    }
  }

  _getTab(owner, tabId) {
    if (typeof tabId !== 'string' || !tabId.trim()) throw new Error('Provide a tab ID.')
    const st = this._owners.get(owner)
    if (!st) throw new Error('Tab not found.')
    this._pruneOwner(st)
    const tab = st.tabs.get(tabId)
    if (!tab || !tab.win || tab.win.isDestroyed()) throw new Error('Tab not found.')
    return { st, tab }
  }

  async _loadUrl(tab, url) {
    const wc = tab.win.webContents
    let timer
    try {
      await Promise.race([
        wc.loadURL(url),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Navigation timed out.')), this._navTimeoutMs)
          if (typeof timer.unref === 'function') timer.unref()
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  _tabInfo(tab) {
    const wc = tab.win.webContents
    return {
      tab: tab.id,
      title: typeof wc.getTitle === 'function' ? String(wc.getTitle() || '') : '',
      url: typeof wc.getURL === 'function' ? redactUrl(wc.getURL()) : '',
      loading: typeof wc.isLoading === 'function' ? Boolean(wc.isLoading()) : false
    }
  }

  async _settle(tab) {
    if (this._settleMs <= 0) return
    await new Promise(resolve => {
      const t = setTimeout(resolve, this._settleMs)
      if (typeof t.unref === 'function') t.unref()
    })
    if (tab.win.isDestroyed()) return
    const wc = tab.win.webContents
    if (typeof wc.isLoading === 'function' && wc.isLoading() && typeof wc.once === 'function') {
      await new Promise(resolve => {
        let done = false
        const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve() }
        const timer = setTimeout(finish, Math.min(this._navTimeoutMs, 5000))
        if (typeof timer.unref === 'function') timer.unref()
        wc.once('did-stop-loading', finish)
        wc.once('did-fail-load', finish)
      })
    }
  }

  async _open(owner, rawUrl) {
    const url = validateUrl(rawUrl)
    const st = this._ensureOwner(owner)
    if (st.tabs.size >= this._maxTabsPerOwner) {
      throw new Error(`Maximum of ${this._maxTabsPerOwner} open tabs reached for this client.`)
    }
    if (this._totalTabs() >= this._maxTotalTabs) {
      throw new Error(`Maximum of ${this._maxTotalTabs} total open tabs reached.`)
    }

    const { BrowserWindow } = this._api()
    const win = new BrowserWindow({
      width: this._width,
      height: this._height,
      show: true,
      autoHideMenuBar: true,
      title: 'PC Use Browser',
      webPreferences: {
        session: st.session,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        plugins: false,
        safeDialogs: true,
        navigateOnDragDrop: false,
        spellcheck: false,
        backgroundThrottling: false
      }
    })

    const wc = win.webContents
    const id = crypto.randomUUID()
    const tab = {
      id,
      owner,
      win,
      wcId: wc.id,
      console: [],
      consoleTotal: 0,
      consoleTruncated: false,
      network: [],
      networkTotal: 0,
      networkTruncated: false
    }

    // Deny all popups / window.open
    if (typeof wc.setWindowOpenHandler === 'function') {
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    }

    // Block webview tags and non-http(s) navigations/redirects
    if (typeof wc.on === 'function') {
      wc.on('will-attach-webview', event => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
      })
      wc.on('will-navigate', (event, navUrl) => {
        if (!isAllowedUrl(navUrl) && event && typeof event.preventDefault === 'function') {
          event.preventDefault()
        }
      })
      wc.on('will-redirect', (event, navUrl) => {
        if (!isAllowedUrl(navUrl) && event && typeof event.preventDefault === 'function') {
          event.preventDefault()
        }
      })
      wc.on('will-frame-navigate', (details, maybeUrl) => {
        const navUrl = typeof maybeUrl === 'string' ? maybeUrl : (details && details.url)
        if (!isAllowedUrl(navUrl) && details && typeof details.preventDefault === 'function') {
          details.preventDefault()
        }
      })
      wc.on('console-message', (event, levelArg, messageArg, lineArg, sourceArg) => {
        const modern = levelArg === undefined && event && typeof event.message === 'string'
        const level = normalizeConsoleLevel(modern ? event.level : levelArg)
        const message = redactText(String(modern ? event.message : (messageArg ?? '')))
        const line = Number(modern ? event.lineNumber : lineArg) || 0
        const source = redactUrl(String(modern ? (event.sourceId || '') : (sourceArg || '')))
        tab.consoleTotal++
        if (tab.console.length >= this._maxConsole) {
          tab.console.shift()
          tab.consoleTruncated = true
        }
        tab.console.push({ level, message, line, source, timestamp: Date.now() })
      })
    }

    if (typeof win.on === 'function') {
      win.on('closed', () => {
        st.tabs.delete(id)
        if (tab.wcId !== undefined) st.byWcId.delete(tab.wcId)
      })
    }

    st.tabs.set(id, tab)
    if (tab.wcId !== undefined) st.byWcId.set(tab.wcId, tab)

    try {
      await this._loadUrl(tab, url)
    } catch (err) {
      st.tabs.delete(id)
      if (tab.wcId !== undefined) st.byWcId.delete(tab.wcId)
      try { if (!win.isDestroyed()) win.destroy() } catch {}
      throw err
    }

    if (win.isDestroyed()) throw new Error('Tab was closed.')
    return this._tabInfo(tab)
  }

  _list(owner) {
    const st = this._owners.get(owner)
    if (!st) return { tabs: [] }
    this._pruneOwner(st)
    return { tabs: [...st.tabs.values()].map(tab => this._tabInfo(tab)) }
  }

  _close(owner, tabId) {
    const { st, tab } = this._getTab(owner, tabId)
    st.tabs.delete(tab.id)
    if (tab.wcId !== undefined) st.byWcId.delete(tab.wcId)
    try { if (!tab.win.isDestroyed()) tab.win.destroy() } catch {}
    return { closed: true, tab: tab.id }
  }

  async _navigate(owner, tabId, rawUrl) {
    const url = validateUrl(rawUrl)
    const { tab } = this._getTab(owner, tabId)
    await this._loadUrl(tab, url)
    if (tab.win.isDestroyed()) throw new Error('Tab was closed.')
    return this._tabInfo(tab)
  }

  async _screenshot(owner, tabId) {
    const { tab } = this._getTab(owner, tabId)
    const wc = tab.win.webContents
    const image = await wc.capturePage()
    if (tab.win.isDestroyed()) throw new Error('Tab was closed.')
    const png = image.toPNG()
    const size = typeof image.getSize === 'function' ? image.getSize() : { width: 0, height: 0 }
    return {
      ...this._tabInfo(tab),
      mimeType: 'image/png',
      base64: png.toString('base64'),
      size: png.length,
      width: size.width,
      height: size.height
    }
  }

  async _inspect(owner, tabId, rawSelector) {
    const selector = validateSelector(rawSelector, false)
    const { tab } = this._getTab(owner, tabId)
    const result = await tab.win.webContents.executeJavaScript(buildInspectScript(selector), true)
    if (tab.win.isDestroyed()) throw new Error('Tab was closed.')
    const elements = Array.isArray(result.elements)
      ? result.elements.map(el => {
          const copy = { ...el }
          if (copy.href) copy.href = redactUrl(copy.href)
          return copy
        })
      : []
    const forms = Array.isArray(result.forms)
      ? result.forms.map(f => {
          const copy = { ...f }
          if (copy.action) copy.action = redactUrl(copy.action)
          return copy
        })
      : []
    return {
      ...this._tabInfo(tab),
      title: result.title || this._tabInfo(tab).title,
      text: result.text || '',
      elements,
      forms,
      truncated: Boolean(result.truncated)
    }
  }

  async _click(owner, tabId, rawSelector) {
    const selector = validateSelector(rawSelector, true)
    const { tab } = this._getTab(owner, tabId)
    const res = await tab.win.webContents.executeJavaScript(buildClickScript(selector), true)
    await this._settle(tab)
    if (tab.win.isDestroyed()) throw new Error('Tab was closed.')
    return {
      ...this._tabInfo(tab),
      clicked: true,
      selector,
      tag: res.tag,
      text: res.text
    }
  }

  async _fill(owner, tabId, rawSelector, rawValue) {
    const selector = validateSelector(rawSelector, true)
    const value = validateValue(rawValue)
    const { tab } = this._getTab(owner, tabId)
    const res = await tab.win.webContents.executeJavaScript(buildFillScript(selector, value), true)
    if (tab.win.isDestroyed()) throw new Error('Tab was closed.')
    return {
      ...this._tabInfo(tab),
      filled: true,
      selector,
      tag: res.tag,
      type: res.type,
      length: value.length
    }
  }

  async _submit(owner, tabId, rawSelector) {
    const selector = validateSelector(rawSelector, false)
    const { tab } = this._getTab(owner, tabId)
    const res = await tab.win.webContents.executeJavaScript(buildSubmitScript(selector), true)
    await this._settle(tab)
    if (tab.win.isDestroyed()) throw new Error('Tab was closed.')
    return {
      ...this._tabInfo(tab),
      submitted: true,
      selector: selector || 'form',
      formId: res.id,
      action: res.action ? redactUrl(res.action) : undefined
    }
  }

  _console(owner, tabId) {
    const { tab } = this._getTab(owner, tabId)
    return {
      ...this._tabInfo(tab),
      total: tab.consoleTotal,
      truncated: tab.consoleTruncated,
      entries: tab.console.map(e => ({ ...e }))
    }
  }

  _network(owner, tabId) {
    const { tab } = this._getTab(owner, tabId)
    const byStatus = {}
    const byType = {}
    let completed = 0
    let failed = 0
    for (const r of tab.network) {
      if (r.error || !r.status) failed++
      else {
        completed++
        const bucket = `${Math.floor(r.status / 100)}xx`
        byStatus[bucket] = (byStatus[bucket] || 0) + 1
      }
      byType[r.resourceType] = (byType[r.resourceType] || 0) + 1
    }
    return {
      ...this._tabInfo(tab),
      summary: {
        total: tab.networkTotal,
        recorded: tab.network.length,
        completed,
        failed,
        byStatus,
        byType
      },
      truncated: tab.networkTruncated,
      requests: tab.network.map(r => ({ ...r }))
    }
  }

  async run(owner, args) {
    const validOwner = validateOwner(owner)
    if (!args || typeof args !== 'object') {
      throw new Error('Provide browser action arguments.')
    }
    const { action, tab, url, selector, value } = args
    if (typeof action !== 'string' || !ACTIONS.has(action)) {
      throw new Error('Unsupported browser action.')
    }
    switch (action) {
      case 'list': return this._list(validOwner)
      case 'open': return this._open(validOwner, url)
      case 'close': return this._close(validOwner, tab)
      case 'navigate': return this._navigate(validOwner, tab, url)
      case 'screenshot': return this._screenshot(validOwner, tab)
      case 'inspect': return this._inspect(validOwner, tab, selector)
      case 'click': return this._click(validOwner, tab, selector)
      case 'fill': return this._fill(validOwner, tab, selector, value)
      case 'submit': return this._submit(validOwner, tab, selector)
      case 'console': return this._console(validOwner, tab)
      case 'network': return this._network(validOwner, tab)
      default: throw new Error('Unsupported browser action.')
    }
  }

  clear(owner) {
    if (owner !== undefined && owner !== null && owner !== '') {
      const st = this._owners.get(owner)
      if (!st) return
      this._owners.delete(owner)
      for (const tab of st.tabs.values()) {
        try { if (tab.win && !tab.win.isDestroyed()) tab.win.destroy() } catch {}
      }
      st.tabs.clear()
      st.byWcId.clear()
      st.inFlight.clear()
      const ses = st.session
      if (ses) {
        try { ses.clearStorageData?.()?.catch?.(() => {}) } catch {}
        try { ses.clearCache?.()?.catch?.(() => {}) } catch {}
        try { ses.clearAuthCache?.()?.catch?.(() => {}) } catch {}
      }
      return
    }
    for (const key of [...this._owners.keys()]) {
      this.clear(key)
    }
  }
}

module.exports = { Browser }
