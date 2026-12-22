'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { workspace, runCommand } = require('../src/files/files.cjs')

test('runCommand default mode executes in workspace, honors timeout and cancellation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-wf-default-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const w = await workspace(dir, 'Temp')

  const ok = await runCommand(w, { command: process.platform==='win32'?'echo ok':'printf ok' })
  assert.equal(ok.exitCode, 0)
  assert.equal(ok.stdout.trim(), 'ok')
  assert.equal(ok.timedOut, false)

  // Timeout kills long-running command
  const timed = await runCommand(w, { command: process.platform==='win32'?'ping -n 4 127.0.0.1 >nul':'sleep 5', timeoutMs: 1000 })
  assert.equal(timed.timedOut, true)

  // AbortController cancels in-flight command
  const ac = new AbortController()
  const running = runCommand(w, { command: process.platform==='win32'?'ping -n 4 127.0.0.1 >nul':'sleep 5', timeoutMs: 10000 }, ac.signal)
  setTimeout(() => ac.abort(), 150)
  const cancelled = await running
  assert.equal(cancelled.timedOut, false)
  assert.notEqual(cancelled.exitCode, 0)
})

test('runCommand sandbox:true fails closed on non-Linux, whole-computer workspace, or missing bwrap', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-wf-failclosed-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const w = await workspace(dir, 'Temp')

  for (const plat of ['darwin', 'win32']) {
    await assert.rejects(
      runCommand(w, { command: 'echo hi', sandbox: true }, undefined, { platform: plat }),
      /Sandbox requires a Linux folder workspace/
    )
  }

  await assert.rejects(
    runCommand({ ...w, whole: true }, { command: 'echo hi', sandbox: true }, undefined, { platform: 'linux' }),
    /Sandbox requires a Linux folder workspace/
  )

  await assert.rejects(
    runCommand(w, { command: 'echo hi', sandbox: true }, undefined, {
      platform: 'linux',
      findBwrap: () => null,
    }),
    /bwrap|bubblewrap/i
  )
})

test('runCommand sandbox:true constructs constrained bwrap invocation with scrubbed env and no network', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-wf-spec-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const w = await workspace(dir, 'Temp')

  let captured
  const fakeSpawn = (exe, args, opts) => {
    captured = { exe, args, opts }
    const { EventEmitter } = require('node:events')
    const child = new EventEmitter()
    child.pid = 999999
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    process.nextTick(() => {
      child.stdout.emit('data', Buffer.from('sandboxed'))
      child.emit('close', 0, null)
    })
    return child
  }

  const prevSecret = process.env.PC_USE_TEST_SECRET
  process.env.PC_USE_TEST_SECRET = 'top-secret-token'
  t.after(() => {
    if (prevSecret === undefined) delete process.env.PC_USE_TEST_SECRET
    else process.env.PC_USE_TEST_SECRET = prevSecret
  })

  const res = await runCommand(w, { command: 'pwd && env', sandbox: true }, undefined, {
    platform: 'linux',
    findBwrap: () => '/usr/bin/bwrap',
    spawn: fakeSpawn,
  })

  assert.equal(res.exitCode, 0)
  assert.equal(res.stdout, 'sandboxed')
  assert.equal(captured.exe, '/usr/bin/bwrap')
  assert.ok(captured.args.includes('--unshare-all'), 'must unshare namespaces including network')
  assert.equal(captured.args.includes('--share-net'), false, 'must not share network')
  assert.ok(captured.args.includes('--die-with-parent'))
  assert.ok(captured.args.includes('--new-session'))
  assert.ok(captured.args.includes('--clearenv'))
  assert.ok(captured.args.includes('--bind'))
  assert.ok(captured.args.includes(w.root))
  assert.ok(captured.args.includes('/work'))
  assert.ok(captured.args.includes('--chdir'))
  assert.deepEqual(captured.opts.env, { PATH: '/usr/bin:/bin' })
  assert.equal(captured.opts.env.PC_USE_TEST_SECRET, undefined)
})

test('runCommand sandbox:true live bubblewrap isolation when bwrap is available on Linux', async t => {
  if (process.platform !== 'linux') return t.skip('Linux only')
  const hasBwrap = ['/usr/bin/bwrap', '/bin/bwrap'].some(p => fs.existsSync(p))
  if (!hasBwrap) return t.skip('Bubblewrap unavailable')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-wf-live-bwrap-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-wf-outside-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret')
  const w = await workspace(dir, 'Temp')

  const prevSecret = process.env.PC_USE_LIVE_SECRET
  process.env.PC_USE_LIVE_SECRET = 'should-not-leak'
  t.after(() => {
    if (prevSecret === undefined) delete process.env.PC_USE_LIVE_SECRET
    else process.env.PC_USE_LIVE_SECRET = prevSecret
  })

  const res = await runCommand(w, {
    command: `pwd; printf "SECRET=%s\\n" "$PC_USE_LIVE_SECRET"; test -e ${JSON.stringify(path.join(outside, 'secret.txt'))} && echo LEAK || echo ISOLATED`,
    sandbox: true,
  })
  // If host kernel restricts unprivileged user namespaces, skip live assertion cleanly
  if (res.exitCode !== 0 && /Operation not permitted|setting up uid map|No permissions to create new namespace/i.test(res.stderr)) {
    return t.skip('Host blocks user namespaces')
  }
  assert.equal(res.exitCode, 0, res.stderr)
  assert.match(res.stdout, /^\/work\b/)
  assert.match(res.stdout, /SECRET=\r?\n/)
  assert.match(res.stdout, /ISOLATED/)
  assert.doesNotMatch(res.stdout, /should-not-leak|LEAK/)
})
