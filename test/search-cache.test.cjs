'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const { SearchCache } = require('../src/files/search-cache.cjs')

const makeReq = (id = 'c1', channel = 'ch1', workspace = 'w1', identity = 'id1') => ({
  id,
  channel,
  args: { workspace, query: 'secret-query' },
  w: { identity, root: '/private/path' },
  rawSecret: 'never-store'
})

test('stores and retrieves prepared entries isolated by connection, channel, workspace, identity, and path', () => {
  let t = 1000
  const cache = new SearchCache({ now: () => t })
  const r1 = makeReq('c1', 'ch1', 'w1', 'id1')
  const val = { version: 'v1', prepared: { tokens: ['alpha'] }, truncated: false }

  a.equal(cache.size, 0)
  a.equal(cache.get(r1, 'a.txt'), undefined)

  cache.set(r1, 'a.txt', val)
  a.equal(cache.size, 1)
  a.deepEqual(cache.get(r1, 'a.txt'), val)

  // Different connection, channel, workspace, identity, or path must all miss
  a.equal(cache.get(makeReq('c2', 'ch1', 'w1', 'id1'), 'a.txt'), undefined)
  a.equal(cache.get(makeReq('c1', 'ch2', 'w1', 'id1'), 'a.txt'), undefined)
  a.equal(cache.get(makeReq('c1', 'ch1', 'w2', 'id1'), 'a.txt'), undefined)
  a.equal(cache.get(makeReq('c1', 'ch1', 'w1', 'id2'), 'a.txt'), undefined)
  a.equal(cache.get(r1, 'b.txt'), undefined)

  // Invalid requests/values are safely ignored
  a.equal(cache.get(null, 'a.txt'), undefined)
  a.equal(cache.get({ id: 'c1' }, 'a.txt'), undefined)
  a.equal(cache.set(r1, '', val), false)
  a.equal(cache.set(r1, 'c.txt', { prepared: [] }), false)
  a.equal(cache.size, 1)
})

test('enforces bounded LRU eviction and hard cap of 512 entries', () => {
  const cache = new SearchCache({ maxEntries: 3, now: () => 1000 })
  const r = makeReq()

  cache.set(r, 'p1', { version: 'v1', prepared: [1], truncated: false })
  cache.set(r, 'p2', { version: 'v2', prepared: [2], truncated: false })
  cache.set(r, 'p3', { version: 'v3', prepared: [3], truncated: false })
  a.equal(cache.size, 3)

  // Access p1 so p2 becomes least-recently used
  a.equal(cache.get(r, 'p1').version, 'v1')

  cache.set(r, 'p4', { version: 'v4', prepared: [4], truncated: true })
  a.equal(cache.size, 3)
  a.equal(cache.get(r, 'p2'), undefined)
  a.equal(cache.get(r, 'p1').version, 'v1')
  a.equal(cache.get(r, 'p3').version, 'v3')
  a.deepEqual(cache.get(r, 'p4'), { version: 'v4', prepared: [4], truncated: true })

  // Hard cap <= 512 even if larger maxEntries requested
  const capped = new SearchCache({ maxEntries: 1000, now: () => 1000 })
  for (let i = 0; i < 600; i++) {
    capped.set(r, `f${i}.txt`, { version: `v${i}`, prepared: i, truncated: false })
  }
  a.equal(capped.size, 512)
  a.equal(capped.get(r, 'f0.txt'), undefined)
  a.equal(capped.get(r, 'f599.txt').version, 'v599')
})

test('enforces 5 minute default TTL and custom TTL expiry', () => {
  let t = 10_000
  const defCache = new SearchCache({ now: () => t })
  const r = makeReq()
  defCache.set(r, 'doc.md', { version: 'v1', prepared: ['doc'], truncated: false })

  t = 10_000 + 5 * 60 * 1000 - 1
  a.equal(defCache.get(r, 'doc.md').version, 'v1')

  t = 10_000 + 5 * 60 * 1000
  a.equal(defCache.get(r, 'doc.md'), undefined)
  a.equal(defCache.size, 0)

  let t2 = 5000
  const shortCache = new SearchCache({ ttlMs: 2000, now: () => t2 })
  shortCache.set(r, 'a.md', { version: 'v1', prepared: [], truncated: false })
  t2 = 6000
  shortCache.set(r, 'b.md', { version: 'v2', prepared: [], truncated: false })
  a.equal(shortCache.sweep(), 0)
  a.equal(shortCache.size, 2)

  // At t2 = 7000, a.md is expired while b.md is still live
  t2 = 7000
  a.equal(shortCache.sweep(), 1)
  a.equal(shortCache.get(r, 'a.md'), undefined)
  a.equal(shortCache.get(r, 'b.md').version, 'v2')

  // At t2 = 8000, b.md expires too
  t2 = 8000
  a.equal(shortCache.sweep(), 1)
  a.equal(shortCache.size, 0)
})

test('clear(matches) receives {id, channel, workspace} scope only and clear() empties all', () => {
  const cache = new SearchCache({ now: () => 1000 })
  const rA1 = makeReq('a', 'ch1', 'w1', 'id1')
  const rA2 = makeReq('a', 'ch2', 'w2', 'id2')
  const rB1 = makeReq('b', 'ch1', 'w1', 'id1')

  cache.set(rA1, 'f1', { version: 'v1', prepared: 1, truncated: false })
  cache.set(rA2, 'f2', { version: 'v2', prepared: 2, truncated: false })
  cache.set(rB1, 'f3', { version: 'v3', prepared: 3, truncated: false })

  const seenScopes = []
  cache.clear(scope => {
    seenScopes.push(scope)
    return scope.id === 'a' && scope.channel === 'ch1'
  })

  for (const s of seenScopes) {
    a.deepEqual(Object.keys(s).sort(), ['channel', 'id', 'workspace'])
  }
  a.equal(cache.get(rA1, 'f1'), undefined)
  a.equal(cache.get(rA2, 'f2').version, 'v2')
  a.equal(cache.get(rB1, 'f3').version, 'v3')
  a.equal(cache.size, 2)

  // clear() with no args clears everything
  cache.clear()
  a.equal(cache.size, 0)
  a.equal(cache.get(rA2, 'f2'), undefined)
  a.equal(cache.get(rB1, 'f3'), undefined)
})
