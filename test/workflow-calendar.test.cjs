'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')

const { nextCalendar } = require('../src/automation/workflow-calendar.cjs')

const utc = iso => Date.parse(iso)

test('computes next UTC occurrence strictly after afterMs including exact and +/-1ms boundaries', () => {
  // 2026-12-21 is Monday (ISO 1)
  const trigger = { kind: 'calendar', days: [1, 3, 5], time: '09:30' }

  // 1ms before 09:30 -> fires today at 09:30:00.000Z
  a.equal(
    nextCalendar(trigger, utc('2026-12-21T09:29:59.999Z')),
    utc('2026-12-21T09:30:00.000Z')
  )

  // Exact match -> strictly after -> Wednesday 2026-12-23
  a.equal(
    nextCalendar(trigger, utc('2026-12-21T09:30:00.000Z')),
    utc('2026-12-23T09:30:00.000Z')
  )

  // 1ms after -> Wednesday 2026-12-23
  a.equal(
    nextCalendar(trigger, utc('2026-12-21T09:30:00.001Z')),
    utc('2026-12-23T09:30:00.000Z')
  )

  // Single day per week exact match -> advances exactly 7 days
  a.equal(
    nextCalendar({ kind: 'calendar', days: [1], time: '09:30' }, utc('2026-12-21T09:30:00.000Z')),
    utc('2026-12-28T09:30:00.000Z')
  )
})

test('maps ISO weekdays accurately (Monday=1 through Sunday=7) and wraps weeks', () => {
  // 2026-12-27 is Sunday (ISO 7), 2026-12-28 is Monday (ISO 1)
  a.equal(
    nextCalendar({ kind: 'calendar', days: [7], time: '00:00' }, utc('2026-12-26T23:59:59.000Z')),
    utc('2026-12-27T00:00:00.000Z')
  )
  a.equal(
    nextCalendar({ kind: 'calendar', days: [1], time: '00:00' }, utc('2026-12-27T00:00:00.000Z')),
    utc('2026-12-28T00:00:00.000Z')
  )
  // Unsorted days subset still picks earliest next day
  a.equal(
    nextCalendar({ kind: 'calendar', days: [7, 2, 5], time: '12:00' }, utc('2026-12-21T12:00:00.000Z')),
    utc('2026-12-22T12:00:00.000Z')
  )
})

test('handles leap years, non-leap Feb, month ends, and year rollover boundaries in UTC', () => {
  // Leap year: 2024-02-28 (Wed=3) -> 2024-02-29 (Thu=4)
  a.equal(
    nextCalendar({ kind: 'calendar', days: [4], time: '08:00' }, utc('2024-02-28T23:59:00.000Z')),
    utc('2024-02-29T08:00:00.000Z')
  )

  // Non-leap year: 2025-02-28 (Fri=5) -> 2025-03-01 (Sat=6)
  a.equal(
    nextCalendar({ kind: 'calendar', days: [6], time: '00:00' }, utc('2025-02-28T23:59:59.999Z')),
    utc('2025-03-01T00:00:00.000Z')
  )

  // Year rollover: 2026-12-31 (Thu=4) 23:59 -> 2027-01-01 (Fri=5) 00:00
  a.equal(
    nextCalendar({ kind: 'calendar', days: [5], time: '00:00' }, utc('2026-12-31T23:59:00.000Z')),
    utc('2027-01-01T00:00:00.000Z')
  )

  // End-of-day 23:59 on 30-day month rollover (2026-04-30 Thu=4 -> 2026-05-01 Fri=5)
  a.equal(
    nextCalendar({ kind: 'calendar', days: [5], time: '23:59' }, utc('2026-04-30T23:59:00.000Z')),
    utc('2026-05-01T23:59:00.000Z')
  )
})

test('defensively rejects invalid trigger fields, ranges, duplicates, extra keys, and invalid afterMs', () => {
  const now = utc('2026-12-21T10:00:00.000Z')
  const valid = { kind: 'calendar', days: [1], time: '10:00' }

  const badTriggers = [
    null,
    undefined,
    'calendar',
    { kind: 'interval', days: [1], time: '10:00' },
    { kind: 'calendar', days: [1], time: '10:00', extra: true },
    { kind: 'calendar', days: [], time: '10:00' },
    { kind: 'calendar', days: [0], time: '10:00' },
    { kind: 'calendar', days: [8], time: '10:00' },
    { kind: 'calendar', days: [1, 1], time: '10:00' },
    { kind: 'calendar', days: [1.5], time: '10:00' },
    { kind: 'calendar', days: ['1'], time: '10:00' },
    { kind: 'calendar', days: [1], time: '9:00' },
    { kind: 'calendar', days: [1], time: '24:00' },
    { kind: 'calendar', days: [1], time: '12:60' },
    { kind: 'calendar', days: [1], time: '12:00:00' },
    { kind: 'calendar', days: [1], time: '' },
    { kind: 'calendar', days: [1], time: 1000 },
  ]
  for (const t of badTriggers) {
    a.throws(() => nextCalendar(t, now), `Expected rejection for trigger: ${JSON.stringify(t)}`)
  }

  const badAfter = [NaN, Infinity, -Infinity, '2026-12-21', null, undefined, 8.64e15, -8.64e15 - 1]
  for (const ms of badAfter) {
    a.throws(() => nextCalendar(valid, ms), `Expected rejection for afterMs: ${String(ms)}`)
  }
})
test('early ISO years do not wrap to the twentieth century',()=>{
 const trigger={kind:'calendar',days:[1,2,3,4,5,6,7],time:'12:00'}
 a.equal(nextCalendar(trigger,utc('0099-06-01T00:00:00Z')),utc('0099-06-01T12:00:00Z'))
})
