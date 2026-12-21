'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { parseHTML } = require('linkedom')

const PREFS_SCRIPT = path.join(__dirname, '..', 'ui', 'preferences.js')

function loadPrefs({ initialStorage = {}, throwStorage = false } = {}) {
  const store = new Map(Object.entries(initialStorage))
  const localStorage = {
    getItem(k) {
      if (throwStorage) throw new Error('Storage disabled')
      return store.has(k) ? store.get(k) : null
    },
    setItem(k, v) {
      if (throwStorage) throw new Error('QuotaExceededError')
      store.set(k, String(v))
    },
    removeItem(k) {
      if (throwStorage) throw new Error('Storage disabled')
      store.delete(k)
    },
  }

  const dom = parseHTML('<!doctype html><html><head></head><body><main id="root"></main></body></html>')
  const { window, document } = dom
  window.localStorage = localStorage

  const sandbox = {
    window,
    document,
    localStorage,
    Object,
    Array,
    String,
    Boolean,
    Set,
    Map,
    JSON,
    Error,
  }
  const code = fs.readFileSync(PREFS_SCRIPT, 'utf8')
  vm.runInNewContext(code, sandbox)
  return { window, document, store, pcPrefs: window.pcPrefs }
}

test('defaults first, apply() sets documentElement.dataset, and get() returns validated defaults', () => {
  const { document, pcPrefs } = loadPrefs()
  a.ok(pcPrefs && typeof pcPrefs.render === 'function' && typeof pcPrefs.get === 'function' && typeof pcPrefs.apply === 'function')

  pcPrefs.apply()
  a.equal(pcPrefs.get('density'), 'comfortable')
  a.equal(pcPrefs.get('textSize'), 'standard')
  a.equal(pcPrefs.get('motion'), 'system')
  a.equal(pcPrefs.get('hints'), 'on')
  a.equal(pcPrefs.get('startup'), 'overview')
  a.equal(pcPrefs.get('unknownKey'), undefined)

  a.equal(document.documentElement.dataset.density, 'comfortable')
  a.equal(document.documentElement.dataset.textSize, 'standard')
  a.equal(document.documentElement.dataset.motion, 'system')
  a.equal(document.documentElement.dataset.hints, 'on')
})

test('render() produces exact Appearance and General pref-group structure with defaults first and no styles/chrome', () => {
  const { document, pcPrefs } = loadPrefs()
  pcPrefs.apply()

  const html = pcPrefs.render({})
  a.equal(typeof html, 'string')
  a.ok(!/<style\b/i.test(html), 'must not emit inline <style>')

  const root = document.getElementById('root')
  root.innerHTML = html

  const groups = root.querySelectorAll('.pref-group')
  a.equal(groups.length, 2)
  a.equal(groups[0].querySelector('h2').textContent.trim(), 'Appearance')
  a.equal(groups[1].querySelector('h2').textContent.trim(), 'General')

  for (const g of groups) {
    const list = g.querySelector('div.panel.pref-list')
    a.ok(list, 'expected div.panel.pref-list inside .pref-group')
    const rows = list.querySelectorAll('label.pref-row')
    a.ok(rows.length >= 1)
    for (const row of rows) {
      const first = row.children[0]
      const second = row.children[1]
      a.equal(first.tagName, 'SPAN')
      a.ok(first.querySelector('strong'))
      a.ok(first.querySelector('small'))
      a.ok(
        second.tagName === 'SELECT' ||
          (second.tagName === 'INPUT' && second.getAttribute('type') === 'checkbox' && second.getAttribute('role') === 'switch'),
        'second child must be native select or checkbox role=switch'
      )
      a.ok(second.getAttribute('data-pref'))
    }
  }

  // Verify exact option order (defaults first) and all 5 keys only
  const prefEls = [...root.querySelectorAll('[data-pref]')]
  a.deepEqual(
    prefEls.map(el => el.getAttribute('data-pref')),
    ['density', 'textSize', 'motion', 'hints', 'startup']
  )
  const optsOf = key => [...root.querySelector(`[data-pref="${key}"]`).querySelectorAll('option')].map(o => o.value)
  a.deepEqual(optsOf('density'), ['comfortable', 'compact'])
  a.deepEqual(optsOf('textSize'), ['standard', 'large'])
  a.deepEqual(optsOf('motion'), ['system', 'reduced'])
  a.deepEqual(optsOf('startup'), ['overview', 'clients', 'monitor', 'history', 'settings'])

  const hintsEl = root.querySelector('[data-pref="hints"]')
  a.equal(hintsEl.getAttribute('role'), 'switch')
  a.equal(hintsEl.hasAttribute('checked'), true)
})

test('restores valid localStorage values, rejects invalid/corrupted values, and survives throwing localStorage', () => {
  const { document, pcPrefs } = loadPrefs({
    initialStorage: {
      'pc-use.prefs': JSON.stringify({
        density: 'compact',
        textSize: 'large',
        motion: 'reduced',
        hints: 'off',
        startup: 'monitor',
      }),
    },
  })
  pcPrefs.apply()
  a.equal(pcPrefs.get('density'), 'compact')
  a.equal(pcPrefs.get('textSize'), 'large')
  a.equal(pcPrefs.get('motion'), 'reduced')
  a.equal(pcPrefs.get('hints'), 'off')
  a.equal(pcPrefs.get('startup'), 'monitor')
  a.equal(document.documentElement.dataset.density, 'compact')
  a.equal(document.documentElement.dataset.textSize, 'large')
  a.equal(document.documentElement.dataset.motion, 'reduced')
  a.equal(document.documentElement.dataset.hints, 'off')

  // Invalid / corrupted values fall back to defaults
  const bad = loadPrefs({
    initialStorage: {
      'pc-use.prefs': JSON.stringify({
        density: 'huge',
        textSize: '<script>',
        motion: 123,
        hints: 'maybe',
        startup: 'admin',
      }),
    },
  })
  bad.pcPrefs.apply()
  a.equal(bad.pcPrefs.get('density'), 'comfortable')
  a.equal(bad.pcPrefs.get('textSize'), 'standard')
  a.equal(bad.pcPrefs.get('motion'), 'system')
  a.equal(bad.pcPrefs.get('hints'), 'on')
  a.equal(bad.pcPrefs.get('startup'), 'overview')

  // Throwing localStorage falls back gracefully without throwing
  const noStorage = loadPrefs({ throwStorage: true })
  noStorage.pcPrefs.apply()
  a.equal(noStorage.pcPrefs.get('density'), 'comfortable')
  a.equal(noStorage.document.documentElement.dataset.density, 'comfortable')
})

test('delegated change handler updates dataset, memory, and localStorage and ignores invalid values', () => {
  const { document, store, pcPrefs } = loadPrefs()
  pcPrefs.apply()

  const root = document.getElementById('root')
  root.innerHTML = pcPrefs.render({})

  const setSelect = (el, val) => {
    for (const opt of el.querySelectorAll('option')) {
      if (opt.value === val) opt.setAttribute('selected', '')
      else opt.removeAttribute('selected')
    }
    el.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }))
  }

  const densityEl = root.querySelector('[data-pref="density"]')
  setSelect(densityEl, 'compact')
  a.equal(pcPrefs.get('density'), 'compact')
  a.equal(document.documentElement.dataset.density, 'compact')

  const hintsEl = root.querySelector('[data-pref="hints"]')
  hintsEl.checked = false
  hintsEl.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }))
  a.equal(pcPrefs.get('hints'), 'off')
  a.equal(document.documentElement.dataset.hints, 'off')

  const startupEl = root.querySelector('[data-pref="startup"]')
  setSelect(startupEl, 'history')
  a.equal(pcPrefs.get('startup'), 'history')

  // Persisted to localStorage
  const saved = JSON.parse(store.get('pc-use.prefs'))
  a.equal(saved.density, 'compact')
  a.equal(saved.hints, 'off')
  a.equal(saved.startup, 'history')

  // Invalid tampered value is ignored
  const fakeOpt = document.createElement('option')
  fakeOpt.setAttribute('value', 'bogus')
  densityEl.appendChild(fakeOpt)
  setSelect(densityEl, 'bogus')
  a.equal(pcPrefs.get('density'), 'compact')
  a.equal(document.documentElement.dataset.density, 'compact')
})
