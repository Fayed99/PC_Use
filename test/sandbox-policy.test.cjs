'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { normalizeSandbox, validateInvocation } = require('../src/execution/sandbox-policy.cjs')

test('normalizeSandbox defaults undefined to native and rejects malformed/unknown fields', () => {
  assert.deepEqual(normalizeSandbox(undefined), { mode: 'native' })
  assert.deepEqual(normalizeSandbox({ mode: 'native' }), { mode: 'native' })

  for (const bad of [null, 'native', 42, [], {}, { mode: 'unknown' }, { mode: 'native', extra: 1 }, { mode: 'native', backend: 'docker' }]) {
    assert.throws(() => normalizeSandbox(bad), `expected reject for ${JSON.stringify(bad)}`)
  }
})

test('normalizeSandbox validates docker and podman modes, local image refs, and limits', () => {
  const dev = normalizeSandbox({
    mode: 'development',
    backend: 'docker',
    image: 'node:22-alpine',
    limits: { cpus: 4, memoryMB: 2048, pids: 256, storageMB: 1024 },
  })
  assert.equal(dev.mode, 'development')
  assert.equal(dev.backend, 'docker')
  assert.equal(dev.image, 'node:22-alpine')
  assert.deepEqual(dev.limits, { cpus: 4, memoryMB: 2048, pids: 256, storageMB: 1024 })
  assert.equal(dev.network, 'development')

  const disp = normalizeSandbox({
    mode: 'disposable',
    backend: 'podman',
    image: 'localhost/pcuse-dev:1.0',
  })
  assert.equal(disp.mode, 'disposable')
  assert.equal(disp.backend, 'podman')
  assert.equal(disp.network, 'none')
  assert.ok(Number.isInteger(disp.limits.cpus))

  // Missing or remote/unsafe image references rejected
  for (const badImage of [undefined, '', 'ghcr.io/org/img:1', 'docker.io/library/alpine', '127.0.0.1:5000/app', '--privileged', 'alpine;id', 'a b']) {
    assert.throws(
      () => normalizeSandbox({ mode: 'restricted', backend: 'docker', image: badImage }),
      `bad image: ${badImage}`
    )
  }

  // Out-of-range, non-int, or unknown limits rejected
  const badLimits = [
    { cpus: 0 },
    { cpus: 9 },
    { cpus: 1.5 },
    { memoryMB: 64 },
    { memoryMB: 16384 },
    { pids: 8 },
    { pids: 1024 },
    { storageMB: 8 },
    { storageMB: 4096 },
    { unknownLimit: 10 },
  ]
  for (const limits of badLimits) {
    assert.throws(
      () => normalizeSandbox({ mode: 'restricted', backend: 'podman', image: 'alpine:3.20', limits }),
      `bad limits: ${JSON.stringify(limits)}`
    )
  }
})

test('normalizeSandbox enforces bubblewrap Linux-only, offline restricted/disposable, no image, storageMB-only limits', () => {
  const bwrap = normalizeSandbox(
    { mode: 'restricted', backend: 'bubblewrap', limits: { storageMB: 256 } },
    { platform: 'linux' }
  )
  assert.deepEqual(bwrap, {
    mode: 'restricted',
    backend: 'bubblewrap',
    network: 'none',
    limits: { storageMB: 256 },
  })

  const bwrapDisp = normalizeSandbox(
    { mode: 'disposable', backend: 'bubblewrap' },
    { platform: 'linux' }
  )
  assert.equal(bwrapDisp.mode, 'disposable')
  assert.equal(bwrapDisp.network, 'none')
  assert.deepEqual(Object.keys(bwrapDisp.limits), ['storageMB'])

  // Non-Linux rejected
  for (const platform of ['darwin', 'win32']) {
    assert.throws(
      () => normalizeSandbox({ mode: 'restricted', backend: 'bubblewrap' }, { platform }),
      /Linux/i
    )
  }

  // Development mode forbidden for bubblewrap
  assert.throws(
    () => normalizeSandbox({ mode: 'development', backend: 'bubblewrap' }, { platform: 'linux' }),
    /development/i
  )

  // Image forbidden for bubblewrap
  assert.throws(
    () => normalizeSandbox({ mode: 'restricted', backend: 'bubblewrap', image: 'alpine' }, { platform: 'linux' }),
    /image/i
  )

  // Non-storageMB limits forbidden for bubblewrap (not enforceable)
  for (const limits of [{ cpus: 2 }, { memoryMB: 512 }, { pids: 64 }, { storageMB: 128, cpus: 2 }]) {
    assert.throws(
      () => normalizeSandbox({ mode: 'restricted', backend: 'bubblewrap', limits }, { platform: 'linux' }),
      /storageMB|limit/i
    )
  }
})

test('validateInvocation skips non-native checks for native policy and enforces all boundaries for non-native', () => {
  const folder = { id: 'w1', root: '/tmp/project', whole: false }
  const whole = { id: 'w2', root: '/', whole: true }

  // Native mode does not block whole volume or custom shells
  assert.doesNotThrow(() =>
    validateInvocation({ mode: 'native' }, { shell: 'zsh', command: 'echo ok', cwd: '.', sandbox: false }, whole)
  )

  const restricted = normalizeSandbox({ mode: 'restricted', backend: 'docker', image: 'node:22-alpine' })
  const dev = normalizeSandbox({ mode: 'development', backend: 'docker', image: 'node:22-alpine' })

  // Valid non-native invocation passes
  assert.doesNotThrow(() =>
    validateInvocation(
      restricted,
      { shell: 'sh', command: 'npm test', cwd: 'packages/app', env: { NODE_ENV: 'test', CI: '1' } },
      folder
    )
  )
  assert.doesNotThrow(() =>
    validateInvocation(restricted, { shell: 'bash', command: 'ls', cwd: '.', sandbox: true }, folder)
  )

  // Reject whole volumes
  assert.throws(() => validateInvocation(restricted, { command: 'ls', cwd: '.' }, whole), /whole/i)

  // Agent cannot weaken owner policy
  assert.throws(() => validateInvocation(restricted, { command: 'ls', sandbox: false }, folder), /weaken|disable|policy/i)
  assert.throws(() => validateInvocation(restricted, { command: 'ls', sandbox: 'native' }, folder), /sandbox/i)

  // Development network rejected when args.sandbox === true
  assert.throws(
    () => validateInvocation(dev, { command: 'npm test', cwd: '.', sandbox: true }, folder),
    /development|network/i
  )
  assert.doesNotThrow(() => validateInvocation(dev, { command: 'npm test', cwd: '.' }, folder))

  // Shell must be sh or bash
  for (const badShell of ['zsh', 'cmd', 'powershell', '/bin/sh', '']) {
    assert.throws(() => validateInvocation(restricted, { shell: badShell, command: 'ls' }, folder), /shell/i)
  }

  // Reject loader & credential env vars and invalid env shapes
  for (const badEnv of [
    'not-an-object',
    { LD_PRELOAD: '/tmp/evil.so' },
    { LD_LIBRARY_PATH: '/tmp' },
    { DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib' },
    { NODE_OPTIONS: '--require /tmp/x.js' },
    { BASH_ENV: '/tmp/rc' },
    { AWS_SECRET_ACCESS_KEY: 'abc' },
    { GITHUB_TOKEN: 'ghp_123' },
    { MY_API_KEY: 'secret' },
    { DB_PASSWORD: 'pw' },
    { SSH_AUTH_SOCK: '/tmp/sock' },
    { '1BAD': 'x' },
    { OK: 'has\0nul' },
  ]) {
    assert.throws(() => validateInvocation(restricted, { command: 'ls', env: badEnv }, folder), /env/i)
  }

  // Reject NUL command
  assert.throws(() => validateInvocation(restricted, { command: 'echo hi\0bad' }, folder), /command|NUL/i)

  // Reject bad cwd or path
  for (const badPath of ['', '/etc/passwd', '../outside', 'a/../b', 'a\\b', 'C:\\win', 'has\0nul']) {
    assert.throws(() => validateInvocation(restricted, { command: 'ls', cwd: badPath }, folder), /cwd|path/i)
    assert.throws(() => validateInvocation(restricted, { command: 'ls', path: badPath }, folder), /cwd|path/i)
  }
})
