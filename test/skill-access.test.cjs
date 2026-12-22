'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')

const { SkillAccess } = require('../src/integrations/skill-access.cjs')

function makeControl() {
  const logs = []
  let expiredCalls = 0
  const clients = new Map([
    ['c1', { id: 'c1', name: 'Claude', active: true }],
    ['c2', { id: 'c2', name: 'Cursor', active: true }],
    ['c3', { id: 'c3', name: 'Inactive', active: false }],
  ])
  return {
    data: { skills: [], log: [] },
    paused: false,
    logs,
    get expiredCalls() { return expiredCalls },
    expire() { expiredCalls += 1 },
    client(id) {
      const c = clients.get(id)
      if (!c) throw Error('Access revoked')
      return c
    },
    locations(id) {
      if (this.paused) throw Error('Sharing paused')
      const c = this.client(id)
      return c.active ? [{ id: 'w1' }] : []
    },
    log(entry, outcome) {
      logs.push({ ...entry, outcome })
    },
  }
}

test('install, grant, state, list, read, and audit enforce exact digests and never log bodies or descriptions', () => {
  const c = makeControl()
  const sa = new SkillAccess(c)

  const s1 = sa.install({
    name: 'code-review',
    description: 'SECRET_DESC_1',
    instructions: 'SECRET_BODY_INSTRUCTIONS_1',
    warnings: [],
  })
  const s2 = sa.install({
    name: 'release-notes',
    description: 'SECRET_DESC_2',
    instructions: 'SECRET_BODY_INSTRUCTIONS_2',
    warnings: ['Contains network URLs.'],
  })

  // Grant atomically scoped per active connection
  sa.grant({ id: 'c1', skills: [{ name: s1.name, digest: s1.digest }] })
  a.deepEqual(sa.state(), { c1: ['code-review'] })

  // Atomic failure: mismatched digest on second skill leaves existing grant untouched
  a.throws(
    () => sa.grant({
      id: 'c1',
      skills: [
        { name: s1.name, digest: s1.digest },
        { name: s2.name, digest: 'wrong-digest' },
      ],
    }),
    /changed|review/i
  )
  a.deepEqual(sa.state(), { c1: ['code-review'] })

  // Duplicate skill in selection rejected atomically
  a.throws(
    () => sa.grant({
      id: 'c1',
      skills: [
        { name: s1.name, digest: s1.digest },
        { name: s1.name, digest: s1.digest },
      ],
    }),
    /changed|review|duplicate/i
  )

  // Inactive connection rejected
  a.throws(() => sa.grant({ id: 'c3', skills: [{ name: s1.name, digest: s1.digest }] }), /active connection/i)

  // list(id) returns only granted summaries without instructions
  a.deepEqual(sa.list('c1'), [{ name: s1.name, description: s1.description, digest: s1.digest }])
  a.deepEqual(sa.list('c2'), [])

  // read(id, {name, digest}) returns {name, untrustedText} only for granted matching digest
  a.deepEqual(sa.read('c1', { name: s1.name, digest: s1.digest }), {
    name: 'code-review',
    untrustedText: 'SECRET_BODY_INSTRUCTIONS_1',
  })
  a.throws(() => sa.read('c1', { name: s2.name, digest: s2.digest }), /not enabled/i)
  a.throws(() => sa.read('c1', { name: s1.name, digest: 'stale-digest' }), /changed|review/i)
  a.throws(() => sa.read('c2', { name: s1.name, digest: s1.digest }), /not enabled/i)

  // Live permission checks via control.expire() and control.locations(id)
  const beforeExpire = c.expiredCalls
  c.paused = true
  a.throws(() => sa.list('c1'), /paused/i)
  a.throws(() => sa.read('c1', { name: s1.name, digest: s1.digest }), /paused/i)
  a.ok(c.expiredCalls > beforeExpire)
  c.paused = false

  // Replacing catalog digest invalidates prior digest grant on list and read
  sa.catalog.rows.set('code-review', { ...sa.catalog.get('code-review'), digest: '0'.repeat(64) })
  a.deepEqual(sa.list('c1'), [])
  a.throws(() => sa.read('c1', { name: s1.name, digest: s1.digest }), /changed|review/i)
  a.throws(() => sa.read('c1', { name: s1.name, digest: '0'.repeat(64) }), /changed|review/i)

  // Audit log NEVER contains skill body or description
  const serializedLogs = JSON.stringify(c.logs)
  a.ok(!serializedLogs.includes('SECRET_BODY_INSTRUCTIONS'))
  a.ok(!serializedLogs.includes('SECRET_DESC'))
})

test('remove revokes across all affected connections only on digest match, and clear revokes scoped or all', () => {
  const c = makeControl()
  const sa = new SkillAccess(c)

  const s1 = sa.install({ name: 'alpha', description: 'd1', instructions: 'i1', warnings: [] })
  const s2 = sa.install({ name: 'beta', description: 'd2', instructions: 'i2', warnings: [] })

  sa.grant({ id: 'c1', skills: [{ name: s1.name, digest: s1.digest }, { name: s2.name, digest: s2.digest }] })
  sa.grant({ id: 'c2', skills: [{ name: s1.name, digest: s1.digest }] })

  // Mismatch throws and does NOT revoke
  a.throws(() => sa.remove({ name: s1.name, digest: 'bad-digest' }))
  a.deepEqual(sa.state(), { c1: ['alpha', 'beta'], c2: ['alpha'] })

  // Valid remove revokes alpha from both c1 and c2
  sa.remove({ name: s1.name, digest: s1.digest })
  a.deepEqual(sa.state(), { c1: ['beta'] })
  a.equal(sa.grants.has('c2'), false)

  // clear(id) and clear()
  sa.grant({ id: 'c2', skills: [{ name: s2.name, digest: s2.digest }] })
  sa.clear('c1')
  a.deepEqual(sa.state(), { c2: ['beta'] })
  sa.clear()
  a.deepEqual(sa.state(), {})
})
