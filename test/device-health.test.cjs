'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const { health, parsePolicy } = require('../src/connectivity/device-health.cjs')

const EXPECTED_HEALTH_KEYS = [
  'arch',
  'cpus',
  'freeMemory',
  'load1',
  'platform',
  'totalMemory',
  'uptime',
]

test('health() returns minimal sync OS metrics without hostnames, IPs, or secrets', () => {
  const h = health()
  assert.deepEqual(Object.keys(h).sort(), EXPECTED_HEALTH_KEYS)
  assert.equal(h.platform, os.platform())
  assert.equal(h.arch, os.arch())
  assert.equal(typeof h.cpus, 'number')
  assert.ok(Number.isInteger(h.cpus) && h.cpus > 0)
  assert.equal(typeof h.freeMemory, 'number')
  assert.equal(typeof h.totalMemory, 'number')
  assert.ok(h.totalMemory > 0 && h.freeMemory >= 0 && h.freeMemory <= h.totalMemory)
  assert.equal(typeof h.uptime, 'number')
  assert.ok(h.uptime >= 0)
  if (os.platform() === 'win32') {
    assert.equal(h.load1, null)
  } else {
    assert.equal(typeof h.load1, 'number')
    assert.ok(Number.isFinite(h.load1))
  }
  assert.equal('hostname' in h, false)
  assert.equal('networkInterfaces' in h, false)
})

test('health() sets load1 to null on Windows and numeric on POSIX with mocked node:os', () => {
  const win = health({
    platform: () => 'win32',
    arch: () => 'x64',
    cpus: () => [{}, {}, {}, {}],
    freemem: () => 2048,
    totalmem: () => 8192,
    uptime: () => 123.9,
    loadavg: () => [0, 0, 0],
  })
  assert.deepEqual(win, {
    platform: 'win32',
    arch: 'x64',
    cpus: 4,
    freeMemory: 2048,
    totalMemory: 8192,
    uptime: 123,
    load1: null,
  })

  const linux = health({
    platform: () => 'linux',
    arch: () => 'arm64',
    cpus: () => [{}, {}],
    freemem: () => 1024,
    totalmem: () => 4096,
    uptime: () => 45.2,
    loadavg: () => [0.75, 0.5, 0.25],
  })
  assert.deepEqual(linux, {
    platform: 'linux',
    arch: 'arm64',
    cpus: 2,
    freeMemory: 1024,
    totalMemory: 4096,
    uptime: 45,
    load1: 0.75,
  })
})

const validPolicy = () => ({
  id: 'dev-box_01.main',
  root: '/srv/project',
  permissions: ['health', 'browse', 'read', 'read_binary', 'upload_binary'],
  jobs: [
    {
      name: 'test_1.run-all',
      command: 'npm test',
      cwd: '.',
      timeoutMs: 30000,
      sandbox: true,
    },
    {
      name: 'lint',
      command: 'npm run lint',
      cwd: 'packages/core',
      timeoutMs: 1000,
      sandbox: false,
    },
  ],
})

test('parsePolicy() accepts valid POSIX and Windows root policies and returns exact schema', () => {
  const parsed = parsePolicy(validPolicy())
  assert.deepEqual(parsed, validPolicy())

  const winRoot = parsePolicy({
    id: 'A',
    root: 'C:\\Users\\dev\\work',
    permissions: [],
    jobs: [],
  })
  assert.equal(winRoot.root, 'C:\\Users\\dev\\work')
  assert.deepEqual(winRoot.permissions, [])
  assert.deepEqual(winRoot.jobs, [])
})

test('parsePolicy() rejects invalid ids, non-absolute roots, extra keys, and bad permissions', () => {
  // Invalid id patterns & lengths
  for (const badId of ['', '-start', '.start', '_start', 'has space', 'a/b', 'a'.repeat(65)]) {
    assert.throws(() => parsePolicy({ ...validPolicy(), id: badId }), `bad id: ${badId}`)
  }

  // Non-absolute or unsafe roots
  for (const badRoot of ['', 'relative/path', './here', 'C:relative', '\\\\server\\share', '/has\0nul']) {
    assert.throws(() => parsePolicy({ ...validPolicy(), root: badRoot }), `bad root: ${badRoot}`)
  }

  // Extra keys (strict mode)
  assert.throws(() => parsePolicy({ ...validPolicy(), extra: 1 }))
  assert.throws(() =>
    parsePolicy({
      ...validPolicy(),
      jobs: [{ ...validPolicy().jobs[0], extra: true }],
    })
  )

  // Invalid or duplicate permissions
  assert.throws(() => parsePolicy({ ...validPolicy(), permissions: ['write'] }))
  assert.throws(() => parsePolicy({ ...validPolicy(), permissions: ['read', 'read'] }))
})

test('parsePolicy() enforces job count, unique names, command, safe relative cwd, timeoutMs, and sandbox', () => {
  // > 16 jobs rejected
  const tooMany = Array.from({ length: 17 }, (_, i) => ({
    name: `job${i}`,
    command: 'echo ok',
    cwd: '.',
    timeoutMs: 1000,
    sandbox: true,
  }))
  assert.throws(() => parsePolicy({ ...validPolicy(), jobs: tooMany }))

  // Duplicate job names rejected
  assert.throws(() =>
    parsePolicy({
      ...validPolicy(),
      jobs: [validPolicy().jobs[0], { ...validPolicy().jobs[0], command: 'echo 2' }],
    })
  )

  // Bad job names
  for (const badName of ['', '_job', '-job', 'job name', 'j'.repeat(65)]) {
    assert.throws(() =>
      parsePolicy({ ...validPolicy(), jobs: [{ ...validPolicy().jobs[0], name: badName }] })
    )
  }

  // Bad commands
  for (const badCmd of ['', '   ', 'x'.repeat(4097)]) {
    assert.throws(() =>
      parsePolicy({ ...validPolicy(), jobs: [{ ...validPolicy().jobs[0], command: badCmd }] })
    )
  }

  // Unsafe / non-portable / absolute cwds
  for (const badCwd of ['', '..', '../escape', 'a/../b', './sub', '/abs', 'C:\\abs', 'a\\b', 'a//b', 'a/', 'a\0b']) {
    assert.throws(
      () => parsePolicy({ ...validPolicy(), jobs: [{ ...validPolicy().jobs[0], cwd: badCwd }] }),
      `bad cwd: ${badCwd}`
    )
  }

  // Bad timeoutMs and sandbox
  for (const badTimeout of [999, 120001, 1500.5, '5000', NaN]) {
    assert.throws(() =>
      parsePolicy({ ...validPolicy(), jobs: [{ ...validPolicy().jobs[0], timeoutMs: badTimeout }] })
    )
  }
  assert.throws(() =>
    parsePolicy({ ...validPolicy(), jobs: [{ ...validPolicy().jobs[0], sandbox: 'true' }] })
  )
})
