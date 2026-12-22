'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { auditReport, writeAudit, _internal } = require('../src/core/audit-export.cjs')

test('auditReport whitelists fields, redacts credentials, omits paths/raw/arbitrary fields, and caps at 1000 events', () => {
  const eventId = crypto.randomUUID()
  const requestId = crypto.randomUUID()

  const log = [
    {
      time: 1700000000123,
      eventId,
      requestId,
      client: 'Claude',
      workspace: 'Project',
      op: 'read',
      outcome: 'Allowed',
      inputDetail: 'Click at (10, 20)',
      plugin: { id: 'repo_tools', tool: 'list_root', secret: 'LEAK_PLUGIN_EXTRA', args: { path: '/etc/passwd' } },
      path: '/home/alice/private/secret.txt',
      args: { path: '/etc/shadow', text: 'RAW_TEXT_BODY' },
      diff: '--- secret diff ---',
      command: 'cat /etc/passwd',
      arbitraryField: 'SHOULD_NOT_APPEAR',
    },
    {
      time: 1700000000456,
      eventId: 'not-a-uuid',
      requestId: 'also-bad',
      client: 'Bot Bearer synth_token_123456',
      workspace: 'Folder API_KEY=synth_key_999',
      op: 'execute_command',
      outcome: 'Blocked',
      inputDetail: 'Type API_KEY=synth_input_777',
      path: 'secrets/.env',
    },
    {
      time: 'not-a-number',
      client: 'Plain',
      workspace: 'Docs',
      op: 'browse',
      outcome: 'Allowed',
    },
  ]

  const jsonText = auditReport(log)
  a.equal(typeof jsonText, 'string')
  const report = JSON.parse(jsonText)

  a.equal(report.version, 1)
  a.equal(typeof report.exportedAt, 'string')
  a.ok(!Number.isNaN(Date.parse(report.exportedAt)))
  a.equal(report.events.length, 3)

  // First event: whitelisted fields preserved, disallowed fields omitted
  const e0 = report.events[0]
  a.deepEqual(e0, {
    time: 1700000000123,
    eventId,
    requestId,
    client: 'Claude',
    workspace: 'Project',
    op: 'read',
    outcome: 'Allowed',
    inputDetail: 'Click at (10, 20)',
    plugin: { id: 'repo_tools', tool: 'list_root' },
  })

  // Second event: invalid UUIDs omitted, credentials redacted
  const e1 = report.events[1]
  a.equal('eventId' in e1, false)
  a.equal('requestId' in e1, false)
  a.equal('path' in e1, false)
  a.equal(e1.client, '[REDACTED]')
  a.equal(e1.workspace, '[REDACTED]')
  a.equal(e1.inputDetail, '[REDACTED]')

  // Third event: non-numeric time omitted
  a.equal('time' in report.events[2], false)

  // No paths, raw data, or secrets anywhere in output
  for (const forbidden of [
    '/home/alice',
    '/etc/shadow',
    'RAW_TEXT_BODY',
    'secret diff',
    'SHOULD_NOT_APPEAR',
    'LEAK_PLUGIN_EXTRA',
    'synth_token_123456',
    'synth_key_999',
    'synth_input_777',
    'secrets/.env',
  ]) {
    a.ok(!jsonText.includes(forbidden), `Report leaked forbidden string: ${forbidden}`)
  }

  // Cap at 1000 newest events (index 0..999)
  const many = Array.from({ length: 1200 }, (_, i) => ({
    time: 2000000 - i,
    client: `Client ${i}`,
    workspace: 'Work',
    op: 'read',
    outcome: 'Allowed',
  }))
  const capped = JSON.parse(auditReport(many))
  a.equal(capped.events.length, 1000)
  a.equal(capped.events[0].time, 2000000)
  a.equal(capped.events[999].time, 2000000 - 999)
})

test('writeAudit creates new UTF-8 file with mode 0600 (wx), refuses overwrite and refuses symlinks', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-audit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const outFile = path.join(dir, 'audit.json')
  await writeAudit(outFile, [{ time: 1700000000000, client: 'A', workspace: 'W', op: 'read', outcome: 'Allowed', path: 'secret.txt' }])

  const listTmp = () => fs.readdirSync(dir).filter(n => n.startsWith('.pc-use-audit-'))
  a.deepEqual(listTmp(), [], 'temp file must be removed after successful export')

  const raw = fs.readFileSync(outFile, 'utf8')
  const parsed = JSON.parse(raw)
  a.equal(parsed.version, 1)
  a.equal(parsed.events.length, 1)
  a.equal('path' in parsed.events[0], false)

  if (process.platform !== 'win32') {
    const mode = fs.statSync(outFile).mode & 0o777
    a.equal(mode, 0o600)
  }

  // Never overwrite existing file and clean up temp on failure
  await a.rejects(writeAudit(outFile, []), /exists|overwrite/i)
  a.deepEqual(listTmp(), [], 'temp file must be removed after overwrite rejection')

  // Reject unsupported filesystem (e.g. ENOTSUP on link) safely without rename fallback and clean up temp
  let unlinkedTemp = null
  const mockFs = {
    constants: fs.constants,
    promises: {
      open: async p => fs.promises.open(p, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600),
      link: async () => { throw Object.assign(Error('ENOTSUP'), { code: 'ENOTSUP' }) },
      unlink: async p => { unlinkedTemp = p; return fs.promises.unlink(p) },
    },
  }
  const unsupDest = path.join(dir, 'unsup.json')
  await a.rejects(_internal.writeAuditWithFs(unsupDest, [], mockFs), /filesystem.*safe atomic/i)
  a.ok(unlinkedTemp && !fs.existsSync(unlinkedTemp))
  a.equal(fs.existsSync(unsupDest), false)
  a.deepEqual(listTmp(), [])

  // Reject UNC path
  await a.rejects(writeAudit('\\\\server\\share\\audit.json', []), /path/i)

  // Never follow symlink to existing file
  const target = path.join(dir, 'target.txt')
  fs.writeFileSync(target, 'keep-me')
  const linkExisting = path.join(dir, 'link-existing.json')
  try { fs.symlinkSync(target, linkExisting) } catch (err) {
    if (process.platform !== 'win32' || err.code !== 'EPERM') throw err
    t.diagnostic('Windows file symlinks unavailable to this account')
    return
  }
  await a.rejects(writeAudit(linkExisting, []))
  a.equal(fs.readFileSync(target, 'utf8'), 'keep-me')
  a.deepEqual(listTmp(), [], 'temp file must be removed after existing symlink rejection')

  // Never follow dangling symlink
  const danglingTarget = path.join(dir, 'never-create.json')
  const linkDangling = path.join(dir, 'link-dangling.json')
  fs.symlinkSync(danglingTarget, linkDangling)
  await a.rejects(writeAudit(linkDangling, []))
  a.equal(fs.existsSync(danglingTarget), false)
  a.deepEqual(listTmp(), [], 'temp file must be removed after dangling symlink rejection')
})
