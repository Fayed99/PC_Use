'use strict'

const DAY_MS = 86_400_000
const MIN_DATE_MS = -8_640_000_000_000_000
const MAX_AFTER_MS = 8_640_000_000_000_000 - 8 * DAY_MS
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const ALLOWED_KEYS = new Set(['kind', 'days', 'time'])

function validateTrigger(trigger) {
  if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger)) {
    throw Error('Invalid calendar trigger: expected object.')
  }
  for (const key of Object.keys(trigger)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw Error(`Unexpected calendar trigger field: ${key}`)
    }
  }
  if (trigger.kind !== 'calendar') {
    throw Error('Invalid calendar trigger kind: expected "calendar".')
  }
  if (!Array.isArray(trigger.days) || trigger.days.length < 1 || trigger.days.length > 7) {
    throw Error('Invalid calendar days: expected 1..7 unique ISO weekdays (1=Monday..7=Sunday).')
  }
  const daySet = new Set()
  for (const d of trigger.days) {
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > 7) {
      throw Error('Invalid calendar weekday: expected integer in 1..7.')
    }
    if (daySet.has(d)) {
      throw Error('Duplicate weekday in calendar trigger.')
    }
    daySet.add(d)
  }
  if (typeof trigger.time !== 'string' || !TIME_RE.test(trigger.time)) {
    throw Error('Invalid calendar time: expected UTC "HH:MM" (00:00..23:59).')
  }
  const hours = Number(trigger.time.slice(0, 2))
  const minutes = Number(trigger.time.slice(3, 5))
  return { daySet, timeOffsetMs: (hours * 60 + minutes) * 60_000 }
}

function nextCalendar(trigger, afterMs) {
  const { daySet, timeOffsetMs } = validateTrigger(trigger)

  if (typeof afterMs !== 'number' || !Number.isFinite(afterMs)) {
    throw Error('Invalid afterMs: expected finite number.')
  }
  if (afterMs < MIN_DATE_MS || afterMs > MAX_AFTER_MS) {
    throw Error('afterMs is out of valid UTC Date range.')
  }

  const utcMidnight = Math.floor(afterMs / DAY_MS) * DAY_MS

  for (let offset = 0; offset <= 7; offset += 1) {
    const candidateMs = utcMidnight + offset * DAY_MS + timeOffsetMs
    if (candidateMs <= afterMs) continue
    const jsDay = new Date(candidateMs).getUTCDay()
    const isoDay = jsDay === 0 ? 7 : jsDay
    if (daySet.has(isoDay)) {
      return candidateMs
    }
  }

  throw Error('Could not compute next calendar occurrence.')
}

module.exports = { nextCalendar }
