'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { readIntegrationFile, _internal } = require('../src/integrations/integration-file.cjs')

test('reads valid local regular .json file up to 256 KiB as UTF-8 string', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-ifile-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const f1 = path.join(dir, 'config.json')
  fs.writeFileSync(f1, '{"ok":true,"name":"café 🌳"}', 'utf8')
  a.equal(readIntegrationFile(f1), '{"ok":true,"name":"café 🌳"}')

  // Exact 256 KiB boundary succeeds
  const fMax = path.join(dir, 'exact.json')
  const exact = ' '.repeat(256 * 1024 - 2) + '{}'
  fs.writeFileSync(fMax, exact, 'utf8')
  a.equal(readIntegrationFile(fMax).length, 256 * 1024)
})

test('rejects UNC/remote paths, non-json extensions, control chars, symlinks, directories, >256KiB, invalid UTF-8, and NUL without leaking paths or contents', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-ifile-bad-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const assertSanitized = (fn, secretPath, secretContent) => {
    a.throws(fn, err => {
      if (secretPath) a.ok(!err.message.includes(secretPath), `error leaked path: ${err.message}`)
      if (secretContent) a.ok(!err.message.includes(secretContent), `error leaked content: ${err.message}`)
      a.ok(err.message.length > 0 && err.message.length < 160)
      return true
    })
  }

  for (const bad of [
    '',
    null,
    123,
    '\\\\fileserver\\share\\secret.json',
    '//fileserver/share/secret.json',
    '\\\\?\\UNC\\fileserver\\share\\secret.json',
    '\\\\.\\PhysicalDrive0\\a.json',
    path.join(dir, 'notes.txt'),
    path.join(dir, 'bad\x00.json'),
  ]) {
    assertSanitized(() => readIntegrationFile(bad), typeof bad === 'string' ? bad : '', '')
  }

  // Directory named .json
  const dirJson = path.join(dir, 'folder.json')
  fs.mkdirSync(dirJson)
  assertSanitized(() => readIntegrationFile(dirJson), dirJson, '')

  // Symlink to valid .json
  const target = path.join(dir, 'real.json')
  fs.writeFileSync(target, '{"secret":"TOPSECRET"}')
  const link = path.join(dir, 'link.json')
  fs.symlinkSync(target, link)
  assertSanitized(() => readIntegrationFile(link), link, 'TOPSECRET')

  // > 256 KiB
  const over = path.join(dir, 'over.json')
  fs.writeFileSync(over, 'a'.repeat(256 * 1024 + 1))
  assertSanitized(() => readIntegrationFile(over), over, 'aaaa')

  // Invalid UTF-8
  const badUtf8 = path.join(dir, 'badutf8.json')
  fs.writeFileSync(badUtf8, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]))
  assertSanitized(() => readIntegrationFile(badUtf8), badUtf8, '')

  // NUL byte
  const nulFile = path.join(dir, 'nul.json')
  fs.writeFileSync(nulFile, Buffer.from('{"a":"b\x00c"}'))
  assertSanitized(() => readIntegrationFile(nulFile), nulFile, 'b\x00c')

  // Missing file -> sanitized error (no path leaked)
  const missing = path.join(dir, 'does-not-exist-unique-marker.json')
  assertSanitized(() => readIntegrationFile(missing), 'does-not-exist-unique-marker', '')
})

test('fails closed when file changes or is replaced during read', () => {
  const fakePath = '/tmp/sensitive-secret-dir/target.json'
  const mkStat = (ino, size, mtimeMs) => ({
    dev: 1,
    ino,
    size,
    mtimeMs,
    isFile: () => true,
    isSymbolicLink: () => false,
  })

  // Case 1: file replaced at path (ino changes between initial lstat and final lstat)
  let lstatCalls = 0
  let readCalls = 0
  const mockFsReplaced = {
    constants: fs.constants,
    lstatSync: () => (++lstatCalls === 1 ? mkStat(100, 2, 1000) : mkStat(200, 2, 1000)),
    openSync: () => 42,
    fstatSync: () => mkStat(100, 2, 1000),
    readSync: (_fd, buf, offset) => {
      if (readCalls++ > 0) return 0
      buf.write('{}', offset, 'utf8')
      return 2
    },
    closeSync: () => {},
  }
  a.throws(
    () => _internal.readWithFs(fakePath, mockFsReplaced),
    err => {
      a.ok(!err.message.includes('sensitive-secret-dir'))
      a.match(err.message, /changed/i)
      return true
    }
  )

  // Case 2: file modified in place (mtimeMs changes on second fstat)
  let fstatCalls = 0
  let readCalls2 = 0
  const mockFsModified = {
    constants: fs.constants,
    lstatSync: () => mkStat(100, 2, 1000),
    openSync: () => 43,
    fstatSync: () => (++fstatCalls === 1 ? mkStat(100, 2, 1000) : mkStat(100, 2, 2000)),
    readSync: (_fd, buf, offset) => {
      if (readCalls2++ > 0) return 0
      buf.write('{}', offset, 'utf8')
      return 2
    },
    closeSync: () => {},
  }
  a.throws(
    () => _internal.readWithFs(fakePath, mockFsModified),
    err => {
      a.ok(!err.message.includes('sensitive-secret-dir'))
      a.match(err.message, /changed/i)
      return true
    }
  )
})
