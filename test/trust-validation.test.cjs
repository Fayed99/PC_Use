'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')

const { Control } = require('../src/core/control.cjs')

function makeFixture({ paused = false } = {}) {
  const data = {
    folders: [
      { id: 'w-active', name: 'Work', root: process.cwd(), identity: 'dev:1', whole: false },
    ],
    clients: [
      {
        id: 'c1',
        name: 'Assistant',
        whole: false,
        volumes: [],
        rules: {
          'w-active': { read: 'allow', write: 'ask', delete: 'ask' },
          // Orphaned/inactive workspace still referenced in rules but not in active folders
          'w-inactive': { write: 'ask' },
        },
      },
    ],
    log: [],
    origin: '',
  }
  const c = new Control(data)
  c.paused = paused
  return c
}

test('accepts valid trust session on active unpaused connection with ask-configured tuple', () => {
  const c = makeFixture({ paused: false })
  c.startTrust({ id: 'c1', minutes: 15, tools: [['w-active', 'write']] })

  const grant = c.trust.get('c1')
  a.ok(grant)
  a.deepEqual(grant.tools, [['w-active', 'write']])
  a.equal(c.permission(c.client('c1'), 'w-active', 'write'), 'allow')
  a.equal(c.permission(c.client('c1'), 'w-active', 'delete'), 'ask')
})

test('rejects malformed trust tuples including extra fields', () => {
  const cases = [
    [['w-active', 'write', 'extra']],
    [['w-active']],
    ['w-active'],
    [{ folder: 'w-active', op: 'write' }],
    [[123, 'write']],
  ]

  for (const tools of cases) {
    const c = makeFixture({ paused: false })
    a.throws(
      () => c.startTrust({ id: 'c1', minutes: 15, tools }),
      `Expected malformed tuple rejection for: ${JSON.stringify(tools)}`
    )
    a.equal(c.trust.has('c1'), false)
  }
})

test('rejects duplicate trust tuples', () => {
  const c = makeFixture({ paused: false })
  a.throws(
    () => c.startTrust({
      id: 'c1',
      minutes: 15,
      tools: [['w-active', 'write'], ['w-active', 'write']],
    }),
    /duplicate|invalid|tool/i
  )
  a.equal(c.trust.has('c1'), false)
})

test('rejects trust for inactive or missing workspace', () => {
  const c = makeFixture({ paused: false })
  a.throws(
    () => c.startTrust({ id: 'c1', minutes: 15, tools: [['w-inactive', 'write']] }),
    /workspace|active|location|folder/i
  )
  a.equal(c.trust.has('c1'), false)
})

test('allows starting trust while sharing is paused', () => {
  const c = makeFixture({ paused: true })
  c.startTrust({ id: 'c1', minutes: 15, tools: [['w-active', 'write']] })

  const grant = c.trust.get('c1')
  a.ok(grant)
  a.deepEqual(grant.tools, [['w-active', 'write']])
  a.equal(c.permission(c.client('c1'), 'w-active', 'write'), 'allow')
})
