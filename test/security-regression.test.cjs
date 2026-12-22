'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { Control } = require('../src/core/control.cjs')
const { auditReport } = require('../src/core/audit-export.cjs')

test('cross-phase isolation: two connections, trust scoping, revoke/pause with pending and uncollected outputs, and clean auditReport', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-secreg-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))

  const dirA = path.join(base, 'ws-a')
  const dirB = path.join(base, 'ws-b')
  fs.mkdirSync(dirA)
  fs.mkdirSync(dirB)
  fs.writeFileSync(path.join(dirA, 'seed-a.txt'), 'alpha-data')
  fs.writeFileSync(path.join(dirB, 'seed-b.txt'), 'beta-data')

  const c = new Control()
  t.after(() => c.pause(true))

  const wA = await c.add(dirA, 'Workspace A')
  const wB = await c.add(dirB, 'Workspace B')

  // Credential-bearing connection names are rejected at save time
  await a.rejects(
    c.save({
      name: 'Bot API_KEY=synth_client_secret_999',
      rules: { [wA.id]: { read: 'allow', create: 'ask' } },
    }),
    /credential|secret/i
  )

  const clientA = await c.save({
    name: 'Assistant A',
    rules: { [wA.id]: { read: 'allow', create: 'ask' } },
  })
  const clientB = await c.save({
    name: 'Reviewer B',
    rules: { [wB.id]: { read: 'allow', create: 'ask' } },
  })
  c.pause(false)

  // 1. Strict workspace & connection isolation on real Control read/create calls
  a.equal((await c.call(clientA.id, 'read', { workspace: wA.id, path: 'seed-a.txt' }, 'local')).text, 'alpha-data')
  a.equal((await c.call(clientB.id, 'read', { workspace: wB.id, path: 'seed-b.txt' }, 'local')).text, 'beta-data')
  await a.rejects(c.call(clientA.id, 'read', { workspace: wB.id, path: 'seed-b.txt' }, 'local'), /denied/i)
  await a.rejects(c.call(clientB.id, 'read', { workspace: wA.id, path: 'seed-a.txt' }, 'local'), /denied/i)

  // 2. Trusted grant on A applies only to A and its granted op; B still requires approval
  c.startTrust({ id: clientA.id, minutes: 15, tools: [[wA.id, 'create']] })
  const createdByTrust = await c.call(
    clientA.id,
    'create',
    { workspace: wA.id, path: 'trusted-note-marker.txt', text: 'Bearer synth_trusted_body_111' },
    'local'
  )
  a.equal(createdByTrust.created, true)
  a.equal(fs.readFileSync(path.join(dirA, 'trusted-note-marker.txt'), 'utf8'), 'Bearer synth_trusted_body_111')

  // B's create still queues for owner approval
  const pendingB1 = await c.call(
    clientB.id,
    'create',
    { workspace: wB.id, path: 'b-waiting-marker.txt', text: 'Bearer synth_b_body_222' },
    'local'
  )
  a.ok(pendingB1.pending)

  // Ending trust on A restores approval requirement for A without cancelling B's pending request
  c.endTrust(clientA.id)
  a.equal(c.pending().some(p => p.key === pendingB1.pending), true)

  // 3. Approved-but-uncollected output and waiting request isolation across revoke(A)
  const pendingA1 = await c.call(
    clientA.id,
    'create',
    { workspace: wA.id, path: 'a-approved-uncollected.txt', text: 'API_KEY=synth_a_uncollected_333' },
    'local'
  )
  const pendingA2 = await c.call(
    clientA.id,
    'create',
    { workspace: wA.id, path: 'a-still-waiting.txt', text: 'should-never-be-created' },
    'local'
  )
  a.ok(pendingA1.pending && pendingA2.pending)

  // Approve A1 but do NOT collect it yet; verify neither B nor A on another channel can collect A1
  const decidedA1 = await c.decide(pendingA1.pending, true)
  a.equal(decidedA1.created, true)
  a.throws(() => c.result(clientB.id, pendingA1.pending, 'local'), /unknown|expired/i)
  a.throws(() => c.result(clientA.id, pendingA1.pending, 'web'), /unknown|expired/i)

  // Revoke A while A2 waits in queue and A1 sits uncollected in done
  c.revoke(clientA.id)
  a.equal(fs.existsSync(path.join(dirA, 'a-still-waiting.txt')), false)
  a.equal(c.pending().some(p => p.key === pendingA2.pending), false)
  a.throws(() => c.result(clientA.id, pendingA1.pending, 'local'), /revoked/i)

  // B's earlier waiting request survived A's revocation and completes cleanly
  a.equal(c.pending().some(p => p.key === pendingB1.pending), true)
  await c.decide(pendingB1.pending, true)
  a.equal(c.result(clientB.id, pendingB1.pending, 'local').created, true)
  a.equal(fs.readFileSync(path.join(dirB, 'b-waiting-marker.txt'), 'utf8'), 'Bearer synth_b_body_222')

  // 4. Pause clears both waiting and approved-but-uncollected outputs for remaining connections
  const pendingB2 = await c.call(
    clientB.id,
    'create',
    { workspace: wB.id, path: 'b-uncollected-before-pause.txt', text: 'token=synth_pause_444' },
    'local'
  )
  const pendingB3 = await c.call(
    clientB.id,
    'create',
    { workspace: wB.id, path: 'b-waiting-before-pause.txt', text: 'never-created-paused' },
    'local'
  )
  await c.decide(pendingB2.pending, true) // approved & uncollected

  c.pause(true)
  a.deepEqual(c.pending(), [])
  a.equal(fs.existsSync(path.join(dirB, 'b-waiting-before-pause.txt')), false)
  a.throws(() => c.result(clientB.id, pendingB2.pending, 'local'), /paused/i)

  // Even after resuming, pre-pause uncollected results remain purged
  c.pause(false)
  a.throws(() => c.result(clientB.id, pendingB2.pending, 'local'), /unknown|expired/i)
  a.throws(() => c.result(clientB.id, pendingB3.pending, 'local'), /unknown|expired/i)

  // 5. Exported auditReport omits all paths/file contents and redacts any synthetic credentials in log entries
  const exportedText = auditReport([
    { time: Date.now(), client: 'Legacy API_KEY=synth_client_secret_999', workspace: wA.name, op: 'read', outcome: 'Allowed', path: 'legacy-secret.txt' },
    ...c.data.log,
  ])
  const report = JSON.parse(exportedText)
  a.equal(report.version, 1)
  a.ok(report.events.length > 1)
  a.equal(report.events[0].client, '[REDACTED]')
  for (const ev of report.events) {
    a.equal('path' in ev, false)
    a.equal('args' in ev, false)
  }
  for (const secret of [
    'synth_client_secret_999',
    'synth_trusted_body_111',
    'synth_b_body_222',
    'synth_a_uncollected_333',
    'synth_pause_444',
    'trusted-note-marker.txt',
    'b-waiting-marker.txt',
    'a-approved-uncollected.txt',
    'legacy-secret.txt',
    dirA,
    dirB,
  ]) {
    a.ok(!exportedText.includes(secret), `auditReport leaked sensitive value: ${secret}`)
  }
})
