'use strict'
;(() => {
 const ext = globalThis.browser || globalThis.chrome
 const $ = id => document.getElementById(id)
 const badgeEl = $('status-badge')
 const originEl = $('tab-origin')
 const statusBox = $('status-box')
 const statusDetail = $('status-detail')
 const form = $('share-form')
 const codeInput = $('code')
 const errorEl = $('error')
 const shareBtn = $('share-btn')
 const stopBtn = $('stop-btn')

 let activeTabId = null
 let activeOrigin = ''
 let isShared = false
 let busy = false

 function parseHttpOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return ''
  try {
   const u = new URL(rawUrl)
   if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin
  } catch {}
  return ''
 }

 function formatExpiry(expiresAt) {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return ''
  try {
   return new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
   return ''
  }
 }

 function updateButtons() {
  shareBtn.disabled = busy || isShared || activeTabId == null || !activeOrigin
  stopBtn.disabled = busy || !isShared
  codeInput.disabled = busy || isShared || activeTabId == null || !activeOrigin
 }

 function renderStatus(res) {
  const data = res && typeof res === 'object' ? res : { shared: false }
  isShared = data.shared === true
  errorEl.textContent = typeof data.error === 'string' ? data.error : ''

  if (isShared) {
   badgeEl.textContent = 'Sharing'
   badgeEl.className = 'badge is-shared'
   const parts = []
   if (data.origin) parts.push(String(data.origin))
   if (data.client) parts.push('Connection: ' + String(data.client))
   const exp = formatExpiry(data.expiresAt)
   if (exp) parts.push('Expires ' + exp)
   parts.push('Sharing continues in the background.')
   statusDetail.textContent = parts.join(' · ')
   statusBox.hidden = false
  } else {
   badgeEl.textContent = 'Not sharing'
   badgeEl.className = 'badge'
   statusDetail.textContent = ''
   statusBox.hidden = true
  }
  updateButtons()
 }

 async function init() {
  busy = true
  updateButtons()
  try {
   const tabs = await ext.tabs.query({ active: true, currentWindow: true })
   const tab = Array.isArray(tabs) ? tabs[0] : null
   const origin = parseHttpOrigin(tab?.url)
   if (tab && typeof tab.id === 'number' && origin) {
    activeTabId = tab.id
    activeOrigin = origin
    originEl.textContent = origin
   } else {
    activeTabId = null
    activeOrigin = ''
    originEl.textContent = 'Unsupported page — open an HTTP or HTTPS tab to share.'
   }
  } catch {
   activeTabId = null
   activeOrigin = ''
   originEl.textContent = 'Unable to read active tab.'
  }

  try {
   const res = await ext.runtime.sendMessage({ type: 'status' })
   busy = false
   renderStatus(res)
  } catch (err) {
   busy = false
   renderStatus({ shared: false, error: err?.message || 'Unable to reach extension worker.' })
  }
 }

 form.addEventListener('submit', async e => {
  e.preventDefault()
  if (busy || isShared || activeTabId == null || !activeOrigin) return
  const code = codeInput.value.trim()
  codeInput.value = ''
  if (!code) {
   errorEl.textContent = 'Paste the one-time code from PC Use.'
   codeInput.focus()
   return
  }
  busy = true
  errorEl.textContent = ''
  updateButtons()
  try {
   const res = await ext.runtime.sendMessage({
    type: 'share',
    code,
    tabId: activeTabId,
    origin: activeOrigin
   })
   busy = false
   renderStatus(res)
  } catch (err) {
   busy = false
   renderStatus({ shared: false, error: err?.message || 'Failed to share tab.' })
  }
 })

 stopBtn.addEventListener('click', async () => {
  if (busy || !isShared) return
  busy = true
  errorEl.textContent = ''
  codeInput.value = ''
  updateButtons()
  try {
   const res = await ext.runtime.sendMessage({ type: 'stop' })
   busy = false
   renderStatus(res)
  } catch (err) {
   busy = false
   renderStatus({ shared: true, error: err?.message || 'Failed to stop sharing.' })
  }
 })

 init()
})()
