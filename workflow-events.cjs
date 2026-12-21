'use strict'

const EVENTS = new Set(['file_created', 'file_updated', 'file_moved'])
const EXTENSION_RX = /^\.[A-Za-z0-9]{1,16}$/
const CONTROL_RX = /[\x00-\x1f\x7f]/
const MAX_PATH_LEN = 4096

function isSafeRelativePath(value, { allowDot = false } = {}) {
  if (typeof value !== 'string' || !value || value.length > MAX_PATH_LEN) return false
  if (CONTROL_RX.test(value) || value.includes('\\') || value.includes(':')) return false
  if (value === '.') return allowDot
  if (value.startsWith('/') || value.endsWith('/')) return false
  const parts = value.split('/')
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') return false
  }
  return true
}

function isValidDebounce(value) {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 300)
}

function matchesEvent(trigger, event, path) {
  if (!trigger || typeof trigger !== 'object' || trigger.kind !== 'event') return false
  if (typeof trigger.event !== 'string' || !EVENTS.has(trigger.event)) return false
  if (typeof event !== 'string' || !EVENTS.has(event) || trigger.event !== event) return false
  if (!isValidDebounce(trigger.debounceSeconds)) return false

  const hasPath = trigger.path !== undefined
  const hasDir = trigger.directory !== undefined
  const hasExt = trigger.extension !== undefined

  if (hasPath && (hasDir || hasExt)) return false
  if (hasPath && !isSafeRelativePath(trigger.path, { allowDot: false })) return false
  if (hasDir && !isSafeRelativePath(trigger.directory, { allowDot: true })) return false
  if (hasExt && (typeof trigger.extension !== 'string' || !EXTENSION_RX.test(trigger.extension))) return false

  // Unfiltered legacy trigger matches when path is undefined (or any safe relative path).
  if (!hasPath && !hasDir && !hasExt) {
    if (path === undefined) return true
    return isSafeRelativePath(path, { allowDot: false })
  }

  if (!isSafeRelativePath(path, { allowDot: false })) return false

  if (hasPath) {
    return path === trigger.path
  }

  if (hasDir && trigger.directory !== '.') {
    if (!path.startsWith(trigger.directory + '/')) return false
  }

  if (hasExt) {
    const slash = path.lastIndexOf('/')
    const base = slash === -1 ? path : path.slice(slash + 1)
    if (base.length <= trigger.extension.length || !base.endsWith(trigger.extension)) return false
  }

  return true
}

module.exports = { matchesEvent }
