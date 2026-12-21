async function pcUsePage(expectedOrigin, args) {
  'use strict'

  const ALLOWED_ACTIONS = new Set([
    'inspect',
    'click',
    'fill',
    'submit',
    'network',
    'upload',
    'download',
  ])
  const MAX_SELECTOR_LEN = 512
  const MAX_VALUE_LEN = 65536
  const MAX_TEXT_CHARS = 16000
  const MAX_CONTROLS = 100
  const MAX_NETWORK_ENTRIES = 200
  const MAX_FILE_BYTES = 4 * 1024 * 1024
  const MAX_BASE64_LEN = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 64

  const SENSITIVE_AUTOCOMPLETE = new Set([
    'current-password',
    'new-password',
    'one-time-code',
    'cc-name',
    'cc-given-name',
    'cc-additional-name',
    'cc-family-name',
    'cc-number',
    'cc-exp',
    'cc-exp-month',
    'cc-exp-year',
    'cc-csc',
    'cc-type',
    'webauthn',
  ])
  const SENSITIVE_FIELD_RX = /(?:^|[^a-z0-9])(pass(?:word|wd)?|pwd|cvv|cvc|csc|card[-_ ]?num(?:ber)?|credit[-_ ]?card|debit[-_ ]?card|pan|ssn|routing[-_ ]?num(?:ber)?|bank[-_ ]?account|iban|pin|otp|2fa|mfa|secret|token)(?:$|[^a-z0-9])/i

  function validateOrigin() {
    if (typeof expectedOrigin !== 'string' || !expectedOrigin) {
      throw new Error('Expected origin is required.')
    }
    let parsedExpected
    try {
      parsedExpected = new URL(expectedOrigin)
    } catch {
      throw new Error('Invalid expected origin.')
    }
    if (parsedExpected.protocol !== 'http:' && parsedExpected.protocol !== 'https:') {
      throw new Error('Only http and https origins are allowed.')
    }
    if (parsedExpected.origin !== expectedOrigin) {
      throw new Error('Expected origin must be a bare http(s) origin.')
    }
    if (!location || (location.protocol !== 'http:' && location.protocol !== 'https:')) {
      throw new Error('Unsupported page protocol. Only http and https pages are allowed.')
    }
    if (location.origin !== expectedOrigin) {
      throw new Error('Origin mismatch: page origin does not match expected origin.')
    }
  }

  function cleanStr(val, maxLen) {
    if (typeof val !== 'string') return ''
    const s = val.replace(/\s+/g, ' ').trim()
    return s.length > maxLen ? s.slice(0, maxLen) : s
  }

  function validateSelector(selector) {
    if (typeof selector !== 'string' || !selector.trim() || selector.length > MAX_SELECTOR_LEN) {
      throw new Error('Provide a CSS selector up to 512 characters.')
    }
    return selector.trim()
  }

  function queryOne(selector) {
    const sel = validateSelector(selector)
    let el
    try {
      el = document.querySelector(sel)
    } catch {
      throw new Error('Invalid CSS selector.')
    }
    if (!el) throw new Error('Element not found for selector.')
    return el
  }

  function getAttr(el, name) {
    return typeof el.getAttribute === 'function' ? el.getAttribute(name) : null
  }

  function getInputType(el) {
    const tag = String(el.tagName || '').toLowerCase()
    if (tag !== 'input') return ''
    return String(el.type || getAttr(el, 'type') || 'text').toLowerCase()
  }

  function isFileInput(el) {
    return String(el.tagName || '').toLowerCase() === 'input' && getInputType(el) === 'file'
  }

  function isSensitiveField(el) {
    const tag = String(el.tagName || '').toLowerCase()
    const type = getInputType(el)
    if (tag === 'input' && (type === 'password' || type === 'hidden')) return true

    const ac = String(getAttr(el, 'autocomplete') || '').toLowerCase().trim()
    if (ac) {
      for (const token of ac.split(/\s+/)) {
        if (SENSITIVE_AUTOCOMPLETE.has(token)) return true
      }
    }

    const markers = [
      el.name,
      el.id,
      getAttr(el, 'name'),
      getAttr(el, 'id'),
      getAttr(el, 'aria-label'),
      getAttr(el, 'placeholder'),
      getAttr(el, 'data-testid'),
    ]
    for (const m of markers) {
      if (typeof m === 'string' && m && SENSITIVE_FIELD_RX.test(m)) return true
    }
    return false
  }

  function parseSameOriginHttpUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return { ok: false, reason: 'Empty URL.' }
    }
    let u
    try {
      u = new URL(rawUrl.trim(), document.baseURI || location.href)
    } catch {
      return { ok: false, reason: 'Invalid URL.' }
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return { ok: false, reason: 'Unsupported URL protocol.' }
    }
    if (u.username || u.password || u.origin !== expectedOrigin) {
      return { ok: false, reason: 'Cross-origin URL is blocked.' }
    }
    return { ok: true, url: u }
  }

  function checkNavigationTarget(el) {
    const link = typeof el.closest === 'function'
      ? (el.closest('a[href]') || el.closest('area[href]'))
      : null
    if (link) {
      const href = getAttr(link, 'href')
      if (href !== null && href.trim() !== '') {
        const checked = parseSameOriginHttpUrl(href)
        if (!checked.ok) {
          throw new Error(`Cross-origin or unsupported navigation is blocked (${checked.reason})`)
        }
      }
    }

    const formAction = getAttr(el, 'formaction')
    if (formAction !== null && formAction.trim() !== '') {
      const checked = parseSameOriginHttpUrl(formAction)
      if (!checked.ok) {
        throw new Error(`Cross-origin form submission is blocked (${checked.reason})`)
      }
    }

    const tag = String(el.tagName || '').toLowerCase()
    const type = getInputType(el)
    if ((tag === 'button' && type !== 'button' && type !== 'reset') || (tag === 'input' && type === 'submit')) {
      const form = el.form || (typeof el.closest === 'function' ? el.closest('form') : null)
      if (form) {
        const actionAttr = getAttr(form, 'action')
        if (actionAttr !== null && actionAttr.trim() !== '') {
          const checked = parseSameOriginHttpUrl(actionAttr)
          if (!checked.ok) {
            throw new Error(`Cross-origin form submission is blocked (${checked.reason})`)
          }
        }
      }
    }
  }

  function dispatchInputEvents(el) {
    if (typeof el.dispatchEvent !== 'function' || typeof Event !== 'function') return
    try { el.dispatchEvent(new Event('input', { bubbles: true })) } catch {}
    try { el.dispatchEvent(new Event('change', { bubbles: true })) } catch {}
  }

  function validateFilename(raw) {
    if (typeof raw !== 'string') throw new Error('Provide a valid filename.')
    const name = raw.trim()
    if (!name || name.length > 255) throw new Error('Invalid filename length.')
    if (name === '.' || name === '..' || /[\/\\]/.test(name) || /[\x00-\x1f\x7f]/.test(name)) {
      throw new Error('Invalid filename: paths and control characters are not allowed.')
    }
    return name
  }

  function decodeBase64Bounded(raw) {
    if (typeof raw !== 'string' || !raw) {
      throw new Error('Provide base64 file data.')
    }
    const compact = raw.replace(/\s+/g, '')
    if (compact.length > MAX_BASE64_LEN) {
      throw new Error('File exceeds maximum allowed size (4 MiB).')
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) {
      throw new Error('Invalid base64 data.')
    }
    let bin
    try {
      bin = atob(compact)
    } catch {
      throw new Error('Invalid base64 data.')
    }
    if (bin.length > MAX_FILE_BYTES) {
      throw new Error('File exceeds maximum allowed size (4 MiB).')
    }
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i)
    }
    return bytes
  }

  function encodeBase64(bytes) {
    const chunkSize = 0x8000
    let binary = ''
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
      let part = ''
      for (let j = 0; j < slice.length; j += 1) {
        part += String.fromCharCode(slice[j])
      }
      binary += part
    }
    return btoa(binary)
  }

  function safeDownloadFilename(el, url, contentDisposition) {
    const attrName = getAttr(el, 'download')
    const candidates = []
    if (typeof attrName === 'string' && attrName.trim()) {
      candidates.push(attrName.trim())
    }
    if (typeof contentDisposition === 'string' && contentDisposition) {
      const m = contentDisposition.match(/filename\*?=(?:UTF-8''|"([^"]+)"|([^;\s]+))/i)
      if (m) {
        const raw = m[1] || m[2] || ''
        if (raw) {
          try { candidates.push(decodeURIComponent(raw)) } catch { candidates.push(raw) }
        }
      }
    }
    const seg = (url.pathname || '').split('/').filter(Boolean).pop()
    if (seg) {
      try { candidates.push(decodeURIComponent(seg)) } catch { candidates.push(seg) }
    }
    for (const c of candidates) {
      const base = String(c).split(/[\/\\]/).pop().replace(/[\x00-\x1f\x7f]/g, '').trim()
      if (base && base !== '.' && base !== '..') {
        return base.slice(0, 255)
      }
    }
    return 'download'
  }

  // 1. Always enforce origin and protocol BEFORE any DOM or API interaction.
  validateOrigin()

  if (!args || typeof args !== 'object') {
    throw new Error('Provide an arguments object with an action.')
  }
  const { action } = args
  if (typeof action !== 'string' || !ALLOWED_ACTIONS.has(action)) {
    throw new Error(`Unsupported action: ${String(action)}`)
  }

  if (action === 'inspect') {
    const rawText = String(document.body?.innerText ?? document.body?.textContent ?? '')
    const normalizedText = rawText.replace(/\s+/g, ' ').trim()
    const textTruncated = normalizedText.length > MAX_TEXT_CHARS
    const text = textTruncated ? normalizedText.slice(0, MAX_TEXT_CHARS) : normalizedText

    const nodeList = document.querySelectorAll(
      'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="textbox"],[contenteditable="true"]'
    )
    const controls = []
    let controlsTruncated = false

    for (const el of nodeList) {
      if (isSensitiveField(el)) continue
      if (controls.length >= MAX_CONTROLS) {
        controlsTruncated = true
        break
      }
      const tag = String(el.tagName || '').toLowerCase()
      const type = getInputType(el)
      const item = {
        tag,
        type: type || undefined,
        role: cleanStr(getAttr(el, 'role') || '', 64) || undefined,
        id: cleanStr(el.id || getAttr(el, 'id') || '', 80) || undefined,
        name: cleanStr(el.name || getAttr(el, 'name') || '', 80) || undefined,
        label: cleanStr(getAttr(el, 'aria-label') || getAttr(el, 'placeholder') || '', 120) || undefined,
        text: tag === 'input' || tag === 'textarea' || tag === 'select'
          ? undefined
          : cleanStr(el.innerText || el.textContent || '', 120) || undefined,
        disabled: Boolean(el.disabled || getAttr(el, 'disabled') !== null),
      }
      if (tag === 'a' && getAttr(el, 'href') !== null) {
        item.sameOrigin = parseSameOriginHttpUrl(getAttr(el, 'href')).ok
      }
      controls.push(item)
    }

    return {
      origin: location.origin,
      title: cleanStr(String(document.title || ''), 200),
      text,
      controls,
      truncated: textTruncated || controlsTruncated,
    }
  }

  if (action === 'click') {
    const el = queryOne(args.selector)
    if (el.disabled || getAttr(el, 'disabled') !== null) {
      throw new Error('Element is disabled.')
    }
    if (isFileInput(el)) {
      throw new Error('File inputs must be interacted with via the upload action.')
    }
    if (isSensitiveField(el)) {
      throw new Error('Interaction with sensitive password or payment fields is blocked.')
    }
    checkNavigationTarget(el)
    if (typeof el.click !== 'function') {
      throw new Error('Element is not clickable.')
    }
    el.click()
    return { clicked: true, tag: String(el.tagName || '').toLowerCase() }
  }

  if (action === 'fill') {
    const el = queryOne(args.selector)
    if (typeof args.value !== 'string' || args.value.length > MAX_VALUE_LEN) {
      throw new Error('Provide a string value up to 65536 characters.')
    }
    if (isFileInput(el)) {
      throw new Error('File inputs must be populated via the upload action.')
    }
    if (isSensitiveField(el)) {
      throw new Error('Filling sensitive password or payment fields is blocked.')
    }
    if (el.disabled || el.readOnly || getAttr(el, 'disabled') !== null || getAttr(el, 'readonly') !== null) {
      throw new Error('Element is not editable.')
    }
    const tag = String(el.tagName || '').toLowerCase()
    const fillable = tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable
    if (!fillable) {
      throw new Error('Element is not fillable.')
    }
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      el.value = args.value
    } else {
      el.textContent = args.value
    }
    dispatchInputEvents(el)
    return { filled: true, tag, length: args.value.length }
  }

  if (action === 'submit') {
    const el = queryOne(args.selector)
    if (isFileInput(el)) {
      throw new Error('File inputs cannot be submitted directly.')
    }
    if (isSensitiveField(el)) {
      throw new Error('Submitting from sensitive password or payment fields is blocked.')
    }
    const tag = String(el.tagName || '').toLowerCase()
    const form = tag === 'form' ? el : (el.form || (typeof el.closest === 'function' ? el.closest('form') : null))
    if (!form) {
      throw new Error('No form found for selector.')
    }
    const actionAttr = getAttr(form, 'action')
    if (actionAttr !== null && actionAttr.trim() !== '') {
      const checked = parseSameOriginHttpUrl(actionAttr)
      if (!checked.ok) {
        throw new Error(`Cross-origin form submission is blocked (${checked.reason})`)
      }
    }
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit()
    } else if (typeof form.submit === 'function') {
      form.submit()
    } else {
      throw new Error('Form cannot be submitted.')
    }
    return { submitted: true }
  }

  if (action === 'network') {
    const rawEntries = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
      ? performance.getEntriesByType('resource')
      : []
    const entries = []
    let total = 0
    for (const item of rawEntries) {
      if (!item || typeof item.name !== 'string') continue
      let u
      try {
        u = new URL(item.name)
      } catch {
        continue
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
      total += 1
      if (entries.length >= MAX_NETWORK_ENTRIES) continue
      entries.push({
        url: `${u.origin}${u.pathname}`.slice(0, 1024),
        initiatorType: cleanStr(String(item.initiatorType || ''), 40),
        duration: Number.isFinite(Number(item.duration)) ? Math.round(Number(item.duration) * 10) / 10 : 0,
        transferSize: Number.isFinite(Number(item.transferSize)) ? Number(item.transferSize) : 0,
        encodedBodySize: Number.isFinite(Number(item.encodedBodySize)) ? Number(item.encodedBodySize) : 0,
        decodedBodySize: Number.isFinite(Number(item.decodedBodySize)) ? Number(item.decodedBodySize) : 0,
        responseStatus: Number.isFinite(Number(item.responseStatus)) ? Number(item.responseStatus) : 0,
      })
    }
    return { entries, total, truncated: total > MAX_NETWORK_ENTRIES }
  }

  if (action === 'upload') {
    const el = queryOne(args.selector)
    if (!isFileInput(el)) {
      throw new Error('Upload target must be a file input element.')
    }
    if (el.disabled || getAttr(el, 'disabled') !== null) {
      throw new Error('File input is disabled.')
    }
    const filename = validateFilename(args.filename)
    const bytes = decodeBase64Bounded(args.data)
    const mimeType = typeof args.mimeType === 'string' && args.mimeType.trim()
      ? args.mimeType.trim().slice(0, 128)
      : 'application/octet-stream'

    if (typeof DataTransfer !== 'function' || typeof File !== 'function') {
      throw new Error('Browser DataTransfer/File API is unavailable.')
    }
    const dt = new DataTransfer()
    const file = new File([bytes], filename, { type: mimeType })
    dt.items.add(file)
    el.files = dt.files
    dispatchInputEvents(el)
    return { uploaded: true, filename, size: bytes.length }
  }

  if (action === 'download') {
    const el = queryOne(args.selector)
    if (String(el.tagName || '').toLowerCase() !== 'a') {
      throw new Error('Download target must be an explicit <a href> element.')
    }
    const href = getAttr(el, 'href')
    if (href === null || !href.trim()) {
      throw new Error('Download link must have an explicit href attribute.')
    }
    if (/^(?:blob|data):/i.test(href.trim())) {
      throw new Error('Object URLs and data URLs are not allowed for downloads.')
    }
    const checked = parseSameOriginHttpUrl(href)
    if (!checked.ok) {
      throw new Error(`Download must be a same-origin http(s) URL (${checked.reason})`)
    }
    const url = checked.url

    const res = await fetch(url.href, {
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'error',
    })
    if (!res || !res.ok) {
      throw new Error(`Download failed with status ${res ? res.status : 'unknown'}.`)
    }
    if (res.redirected) {
      throw new Error('Redirects are not allowed for downloads.')
    }
    if (res.url) {
      const finalCheck = parseSameOriginHttpUrl(res.url)
      if (!finalCheck.ok) {
        throw new Error('Download response origin mismatch.')
      }
    }

    const clHeader = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null
    if (clHeader !== null && Number(clHeader) > MAX_FILE_BYTES) {
      if (res.body && typeof res.body.cancel === 'function') {
        try { await res.body.cancel() } catch {}
      }
      throw new Error('Download exceeds maximum allowed size (4 MiB).')
    }

    let bytes
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader()
      const chunks = []
      let total = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
        total += chunk.byteLength
        if (total > MAX_FILE_BYTES) {
          if (typeof reader.cancel === 'function') {
            try { await reader.cancel() } catch {}
          }
          throw new Error('Download exceeds maximum allowed size (4 MiB).')
        }
        chunks.push(chunk)
      }
      bytes = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
    } else if (typeof res.arrayBuffer === 'function') {
      const ab = await res.arrayBuffer()
      if (ab.byteLength > MAX_FILE_BYTES) {
        throw new Error('Download exceeds maximum allowed size (4 MiB).')
      }
      bytes = new Uint8Array(ab)
    } else {
      throw new Error('Response body is unreadable.')
    }

    const cd = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-disposition') : null
    const filename = safeDownloadFilename(el, url, cd)
    return { filename, data: encodeBase64(bytes) }
  }

  throw new Error(`Unsupported action: ${String(action)}`)
}
