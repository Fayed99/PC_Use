'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const { Automations } = require('../src/automation/automation.cjs')

test('validates constructor, scope, command, and trigger constraints', () => {
  a.throws(() => new Automations(), /request/)
  a.throws(() => new Automations({ request: () => {}, now: 123 }), /now/)

  let t = 1_000_000
  const auto = new Automations({ request: async () => ({ pending: 'p1' }), now: () => t })
  const scope = { id: 'client-1', channel: 'ch-1', workspace: 'ws-1' }

  // Invalid scope / command / cwd
  a.throws(() => auto.add(null, { command: 'ls', delaySeconds: 5 }), /scope/)
  a.throws(() => auto.add({ id: '', workspace: 'ws-1' }, { command: 'ls', delaySeconds: 5 }), /owner id/)
  a.throws(() => auto.add({ id: 'c1', workspace: '' }, { command: 'ls', delaySeconds: 5 }), /workspace/)
  a.throws(() => auto.add(scope, { command: '', delaySeconds: 5 }), /command/)
  a.throws(() => auto.add(scope, { command: 'ls', cwd: 123, delaySeconds: 5 }), /cwd/)

  // Trigger exclusivity and bounds
  a.throws(() => auto.add(scope, { command: 'ls' }), /exactly one trigger/)
  a.throws(() => auto.add(scope, { command: 'ls', delaySeconds: 10, intervalSeconds: 60 }), /exactly one trigger/)
  a.throws(() => auto.add(scope, { command: 'ls', intervalSeconds: 60, event: 'file_created' }), /exactly one trigger/)
  a.throws(() => auto.add(scope, { command: 'ls', delaySeconds: 0 }), /delaySeconds/)
  a.throws(() => auto.add(scope, { command: 'ls', delaySeconds: 1.5 }), /delaySeconds/)
  a.throws(() => auto.add(scope, { command: 'ls', intervalSeconds: 59 }), /intervalSeconds/)
  a.throws(() => auto.add(scope, { command: 'ls', intervalSeconds: 30 }), /intervalSeconds/)
  a.throws(() => auto.add(scope, { command: 'ls', intervalSeconds: 90000 }), /intervalSeconds/)
  a.throws(() => auto.add(scope, { command: 'ls', event: 'file_deleted' }), /Event must be one of/)
})

test('one-shot delaySeconds fires once via request(scope, command, cwd) and removes itself', async () => {
  let t = 10_000
  const calls = []
  const auto = new Automations({
    now: () => t,
    request: async (scope, command, cwd) => {
      calls.push({ scope, command, cwd })
      return { pending: `req-${calls.length}` }
    }
  })

  const scope = { id: 'c1', channel: 'ch1', workspace: 'w1' }
  const added = auto.add(scope, { command: 'npm test', delaySeconds: 15 })
  a.equal(added.kind, 'delay')
  a.equal(added.cwd, '.')
  a.equal(added.nextRunAt, 25_000)
  a.equal(auto.list(scope).length, 1)

  // Before delay elapses
  t = 24_999
  a.deepEqual(await auto.tick(), [])
  a.equal(calls.length, 0)

  // At delay time
  t = 25_000
  const res = await auto.tick()
  a.equal(res.length, 1)
  a.equal(res[0].pending, 'req-1')
  a.deepEqual(calls[0], { scope: { id: 'c1', channel: 'ch1', workspace: 'w1' }, command: 'npm test', cwd: '.' })

  // Removed after firing; subsequent ticks never fire again
  a.deepEqual(auto.list(scope), [])
  t = 100_000
  a.deepEqual(await auto.tick(), [])
  a.equal(calls.length, 1)
})

test('intervalSeconds enforces 60s minimum, prevents catch-up flood, and respects maxRuns', async () => {
  let t = 100_000
  const calls = []
  const auto = new Automations({
    now: () => t,
    maxRuns: 2,
    request: async (scope, command, cwd) => {
      calls.push({ t, scope, command, cwd })
      return { pending: `p-${calls.length}` }
    }
  })

  const scope = { id: 'c1', channel: 'ch1', workspace: 'w1' }
  const item = auto.add(scope, { command: 'git status', cwd: 'sub', intervalSeconds: 60 })
  a.equal(item.nextRunAt, 160_000)

  // Jump ahead 10 minutes: must fire ONLY ONCE (no catch-up flood) and anchor next run to currentNow + 60s
  t = 700_000
  const r1 = await auto.tick()
  a.equal(r1.length, 1)
  a.equal(r1[0].pending, 'p-1')
  a.equal(calls.length, 1)
  a.equal(auto.list(scope)[0].nextRunAt, 760_000)

  // Still not due at 759_999
  t = 759_999
  a.deepEqual(await auto.tick(), [])

  // Second run reaches maxRuns=2 and auto-removes
  t = 760_000
  const r2 = await auto.tick()
  a.equal(r2.length, 1)
  a.equal(r2[0].pending, 'p-2')
  a.deepEqual(auto.list(scope), [])
})

test('event triggers match owner/workspace/event and suppress rapid bursts via cooldown', async () => {
  let t = 50_000
  const calls = []
  const auto = new Automations({
    now: () => t,
    eventCooldownMs: 5000,
    request: async (scope, command, cwd) => {
      calls.push({ t, scope, command, cwd })
      return { pending: `ev-${calls.length}` }
    }
  })

  const sA = { id: 'owner-a', channel: 'ch-a', workspace: 'ws-1' }
  const sB = { id: 'owner-b', channel: 'ch-b', workspace: 'ws-1' }
  auto.add(sA, { command: 'lint', event: 'file_updated' })
  auto.add(sA, { command: 'index', event: 'file_created' })
  auto.add(sB, { command: 'other', event: 'file_updated' })

  // Invalid event rejected
  await a.rejects(auto.emit(sA, 'unknown_event'), /Event must be one of/)

  // Owner-a file_updated fires only owner-a's file_updated automation
  const r1 = await auto.emit(sA, 'file_updated')
  a.equal(r1.length, 1)
  a.equal(r1[0].command, 'lint')
  a.equal(r1[0].pending, 'ev-1')
  a.equal(calls.length, 1)

  // Rapid burst within cooldown is suppressed (no queue flood)
  t = 52_000
  a.deepEqual(await auto.emit(sA, 'file_updated'), [])
  a.equal(calls.length, 1)

  // Different event for same owner still fires
  const rCreated = await auto.emit(sA, 'file_created')
  a.equal(rCreated.length, 1)
  a.equal(rCreated[0].command, 'index')

  // After cooldown passes, file_updated fires again (even when channel omitted on emit)
  t = 55_000
  const r2 = await auto.emit({ id: 'owner-a', workspace: 'ws-1' }, 'file_updated')
  a.equal(r2.length, 1)
  a.equal(r2[0].pending, 'ev-3')

  // Owner-b is isolated and unaffected by owner-a events
  a.equal(calls.filter(c => c.scope.id === 'owner-b').length, 0)
  const rB = await auto.emit(sB, 'file_updated')
  a.equal(rB.length, 1)
  a.equal(rB[0].command, 'other')
})

test('prevents overlapping in-flight requests and isolates request errors', async () => {
  let t = 1_000
  let releaseFirst
  const started = []
  const auto = new Automations({
    now: () => t,
    eventCooldownMs: 0,
    request: async (scope, command) => {
      started.push({ id: scope.id, command })
      if (command === 'slow') {
        await new Promise(resolve => { releaseFirst = resolve })
        return { pending: 'slow-1' }
      }
      if (command === 'boom') {
        throw new Error('Paused by owner')
      }
      return { pending: 'ok-1' }
    }
  })

  const s1 = { id: 'c1', channel: 'ch1', workspace: 'w1' }
  const s2 = { id: 'c2', channel: 'ch2', workspace: 'w2' }
  auto.add(s1, { command: 'slow', event: 'file_moved' })
  auto.add(s1, { command: 'boom', intervalSeconds: 60 })
  auto.add(s2, { command: 'ok', intervalSeconds: 60 })

  // Start slow event request, then emit again concurrently while in-flight
  const p1 = auto.emit(s1, 'file_moved')
  const p2 = auto.emit(s1, 'file_moved')
  a.deepEqual(await p2, [])
  a.equal(started.filter(x => x.command === 'slow').length, 1)
  releaseFirst()
  const rSlow = await p1
  a.equal(rSlow.length, 1)
  a.equal(rSlow[0].pending, 'slow-1')

  // Error in c1's request does not prevent c2's automation from firing on the same tick
  t = 61_000
  const tickRes = await auto.tick()
  a.equal(tickRes.length, 2)
  const errItem = tickRes.find(r => r.command === 'boom')
  const okItem = tickRes.find(r => r.command === 'ok')
  a.equal(errItem.pending, null)
  a.match(errItem.error, /Paused by owner/)
  a.equal(okItem.pending, 'ok-1')
})

test('owner isolation on list/cancel, clear(predicate), bounded counts, and expiry', async () => {
  let t = 1000
  const auto = new Automations({
    now: () => t,
    maxPerOwner: 2,
    maxTotal: 3,
    ttlMs: 120_000,
    request: async () => ({ pending: 'p' })
  })

  const sA1 = { id: 'a', channel: 'c1', workspace: 'w1' }
  const sA2 = { id: 'a', channel: 'c2', workspace: 'w2' }
  const sB1 = { id: 'b', channel: 'c1', workspace: 'w1' }

  const a1 = auto.add(sA1, { command: 'cmd1', event: 'file_created' })
  const a2 = auto.add(sA2, { command: 'cmd2', intervalSeconds: 60 })

  // Per-owner cap enforced
  a.throws(() => auto.add(sA1, { command: 'cmd3', delaySeconds: 10 }), /Maximum of 2/)

  const b1 = auto.add(sB1, { command: 'cmdB', event: 'file_moved' })

  // Global cap enforced
  a.throws(() => auto.add({ id: 'c', channel: 'c1', workspace: 'w1' }, { command: 'cmdC', delaySeconds: 10 }), /Maximum of 3/)

  // list isolation and filtering
  a.equal(auto.list({ id: 'a' }).length, 2)
  a.equal(auto.list({ id: 'a', workspace: 'w1' }).length, 1)
  a.equal(auto.list({ id: 'a', channel: 'c2' }).length, 1)
  a.equal(auto.list({ id: 'b' }).length, 1)

  // cancel enforces owner isolation
  a.throws(() => auto.cancel(sB1, a1.key), /Automation not found/)
  a.deepEqual(auto.cancel(sA1, a1.key), { cancelled: true, key: a1.key })
  a.equal(auto.list({ id: 'a' }).length, 1)

  // clear(predicate) removes matching scopes only
  a.throws(() => auto.clear('not-a-fn'), /Predicate must be a function/)
  const removedA = auto.clear(s => s.id === 'a')
  a.equal(removedA, 1)
  a.equal(auto.list({ id: 'a' }).length, 0)
  a.equal(auto.list({ id: 'b' }).length, 1)
  a.equal(auto.list({ id: 'b' })[0].key, b1.key)

  // Expiry prunes old automations automatically
  t = 121_000
  a.deepEqual(auto.list({ id: 'b' }), [])
  a.throws(() => auto.cancel(sB1, b1.key), /Automation not found/)

  // Slots are freed after expiry; clear() removes all
  auto.add(sA1, { command: 'fresh', event: 'file_updated' })
  auto.add(sB1, { command: 'freshB', event: 'file_updated' })
  a.equal(auto.clear(), 2)
  a.deepEqual(auto.list({ id: 'a' }), [])
  a.deepEqual(auto.list({ id: 'b' }), [])
})
