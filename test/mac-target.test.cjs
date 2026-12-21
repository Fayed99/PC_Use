'use strict'
const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const SWIFT_PATH = path.join(__dirname, '..', 'native', 'input-mac.swift')
const HEX64_RX = /^[0-9a-f]{64}$/

test('native/input-mac.swift exists and enforces AXUIElement-only security boundaries', () => {
  a.ok(fs.existsSync(SWIFT_PATH), 'native/input-mac.swift must exist')
  const src = fs.readFileSync(SWIFT_PATH, 'utf8')

  // Required Apple frameworks and targeted AX APIs
  for (const required of [
    'import AppKit',
    'import ApplicationServices',
    'AXUIElement',
    'AXIsProcessTrusted()',
    'AXUIElementGetPid',
    'kAXPressAction',
    'kAXValueAttribute',
    'kAXIdentifierAttribute',
    'AXSecureTextField',
    'SHA256',
    'launchDate',
    'executableURL'
  ]) {
    a.ok(src.includes(required), `Expected native/input-mac.swift to reference ${required}`)
  }

  // Forbidden APIs: no global input, no focus stealing, no shell/process spawning, no permission prompts
  const forbidden = [
    /\bCGEvent\b/,
    /\bCGWarpMouseCursorPosition\b/,
    /\bCGAssociateMouseAndMouseCursorPosition\b/,
    /\bCGDisplayMoveCursorToPoint\b/,
    /\.activate\s*\(/,
    /\bkAXRaiseAction\b/,
    /\bkAXTrustedCheckOptionPrompt\b/,
    /\bAXTrustedCheckOptionPrompt\b/,
    /\bNSTask\b/,
    /\bProcess\s*\(/,
    /\bpopen\s*\(/,
    /\/bin\/sh\b/
  ]
  for (const rx of forbidden) {
    a.ok(!rx.test(src), `Forbidden API pattern found in native/input-mac.swift: ${rx}`)
  }

  // Must expose all 4 actions and fail closed on ambiguous/stale targets
  for (const token of ['"list"', '"inspect"', '"click"', '"type"', 'ambiguous', 'stale']) {
    a.ok(src.toLowerCase().includes(token.toLowerCase()), `Expected handling for ${token}`)
  }

  // Must bound AX tree traversal and text input
  a.match(src, /maxDepth|MAX_DEPTH/i)
  a.match(src, /maxNodes|MAX_NODES/i)
  a.match(src, /maxElements|MAX_ELEMENTS/i)
})

test('macOS swiftc compiles native/input-mac.swift and handles list and fail-closed errors without real input', { skip: process.platform !== 'darwin' }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-mac-target-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))

  const bin = path.join(dir, 'input-mac')
  execFileSync('swiftc', ['-O', SWIFT_PATH, '-o', bin], { stdio: 'pipe', timeout: 60000 })

  const runHelper = payload => {
    const raw = execFileSync(bin, [], {
      input: typeof payload === 'string' ? payload : JSON.stringify(payload),
      encoding: 'utf8',
      timeout: 15000
    })
    return JSON.parse(raw.trim())
  }

  // list returns running apps with 64-char sha256 ids and installed app names
  const listed = runHelper({ action: 'list' })
  a.equal(listed.error, undefined)
  a.ok(Array.isArray(listed.apps))
  a.ok(Array.isArray(listed.installed))
  for (const app of listed.apps) {
    a.match(app.id, HEX64_RX)
    a.equal(typeof app.name, 'string')
    a.ok(Number.isInteger(app.pid) && app.pid > 0)
  }
  for (const name of listed.installed) {
    a.equal(typeof name, 'string')
    a.ok(name.length > 0)
  }

  // Invalid JSON and unsupported actions return { error }
  const badJson = runHelper('{not-json')
  a.equal(typeof badJson.error, 'string')

  const badAction = runHelper({ action: 'eval' })
  a.equal(typeof badAction.error, 'string')

  // Non-existent / stale appId fails closed on inspect, click, and type (no real input performed)
  const fakeAppId = '0'.repeat(64)
  const fakeElId = '1'.repeat(64)
  for (const req of [
    { action: 'inspect', appId: fakeAppId },
    { action: 'click', appId: fakeAppId, elementId: fakeElId },
    { action: 'type', appId: fakeAppId, elementId: fakeElId, text: 'hello' },
    { action: 'type', appId: fakeAppId, elementId: fakeElId }
  ]) {
    const res = runHelper(req)
    a.equal(typeof res.error, 'string', `Expected error for ${JSON.stringify(req)}`)
  }
})
