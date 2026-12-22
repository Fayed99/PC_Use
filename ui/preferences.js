(function () {
  'use strict'

  const STORAGE_KEY = 'pc-use.prefs'

  const SCHEMA = {
    density: ['comfortable', 'compact'],
    textSize: ['standard', 'large'],
    motion: ['system', 'reduced'],
    hints: ['on', 'off'],
    startup: ['overview', 'clients', 'monitor', 'history', 'settings'],
  }

  const DATASET_KEYS = ['density', 'textSize', 'motion', 'hints']

  let values = defaults()
  let listenerBound = false

  function defaults() {
    const out = {}
    for (const key of Object.keys(SCHEMA)) {
      out[key] = SCHEMA[key][0]
    }
    return out
  }

  function isValid(key, value) {
    return Object.prototype.hasOwnProperty.call(SCHEMA, key) &&
      typeof value === 'string' &&
      SCHEMA[key].includes(value)
  }

  function load() {
    const next = defaults()
    let raw = null
    try {
      raw = window.localStorage && window.localStorage.getItem(STORAGE_KEY)
    } catch {
      return next
    }
    if (typeof raw !== 'string' || !raw || raw.length > 4096) return next
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return next
      for (const key of Object.keys(SCHEMA)) {
        if (isValid(key, parsed[key])) next[key] = parsed[key]
      }
    } catch {
      return next
    }
    return next
  }

  function save() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(values))
      }
    } catch {
      // Ignore storage errors offline or when storage is unavailable.
    }
  }

  function syncDataset() {
    const root = typeof document !== 'undefined' && document.documentElement
    if (!root || !root.dataset) return
    for (const key of DATASET_KEYS) {
      root.dataset[key] = values[key]
    }
  }

  function bindDelegatedChange() {
    if (listenerBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
    listenerBound = true
    document.addEventListener('change', event => {
      const target = event && event.target
      if (!target || typeof target.getAttribute !== 'function') return
      const key = target.getAttribute('data-pref')
      if (!key || !Object.prototype.hasOwnProperty.call(SCHEMA, key)) return

      const isSwitch = target.tagName === 'INPUT' && target.getAttribute('type') === 'checkbox'
      const nextValue = isSwitch ? (target.checked ? 'on' : 'off') : String(target.value)
      if (!isValid(key, nextValue)) {
        try {
          if (isSwitch) target.checked = values[key] === 'on'
          else target.value = values[key]
        } catch {}
        return
      }
      values[key] = nextValue
      save()
      syncDataset()
    })
  }

  function renderSelect(key, title, desc, options) {
    const current = values[key]
    const items = options
      .map(([val, label]) => `<option value="${val}"${current === val ? ' selected' : ''}>${label}</option>`)
      .join('')
    return (
      `<label class="pref-row">` +
      `<span><strong>${title}</strong><small>${desc}</small></span>` +
      `<select data-pref="${key}">${items}</select>` +
      `</label>`
    )
  }

  function renderSwitch(key, title, desc) {
    const checked = values[key] === 'on' ? ' checked' : ''
    return (
      `<label class="pref-row">` +
      `<span><strong>${title}</strong><small>${desc}</small></span>` +
      `<input type="checkbox" role="switch" data-pref="${key}"${checked}>` +
      `</label>`
    )
  }

  function render(_state) {
    return (
      `<section class="prefs">` +
      `<div class="pref-group">` +
      `<h2>Appearance</h2>` +
      `<div class="panel pref-list">` +
      renderSelect('density', 'Density', 'Adjust spacing between rows and controls.', [
        ['comfortable', 'Comfortable'],
        ['compact', 'Compact'],
      ]) +
      renderSelect('textSize', 'Text size', 'Choose the base reading size across the app.', [
        ['standard', 'Standard'],
        ['large', 'Large'],
      ]) +
      renderSelect('motion', 'Motion', 'Follow system motion settings or reduce transitions.', [
        ['system', 'System'],
        ['reduced', 'Reduced'],
      ]) +
      renderSwitch('hints', 'Hints', 'Show brief helper tips on panels and controls.') +
      `</div>` +
      `</div>` +
      `<div class="pref-group">` +
      `<h2>General</h2>` +
      `<div class="panel pref-list">` +
      renderSelect('startup', 'Startup page', 'Choose which view opens when PC Use starts.', [
        ['overview', 'Dashboard'],
        ['clients', 'Connections'],
        ['monitor', 'System'],
        ['history', 'Activity'],
        ['settings', 'Settings'],
      ]) +
      `</div>` +
      `</div>` +
      `</section>`
    )
  }

  function get(key) {
    return Object.prototype.hasOwnProperty.call(SCHEMA, key) ? values[key] : undefined
  }

  function apply() {
    values = load()
    syncDataset()
    bindDelegatedChange()
    return { ...values }
  }

  bindDelegatedChange()
  window.pcPrefs = { render, get, apply }
})()
