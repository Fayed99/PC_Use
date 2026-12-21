'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const SCRIPT_PATH = path.join(__dirname, '..', 'native', 'input-win.ps1')

const sha256Hex = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

test('native/input-win.ps1 exists, is UTF-8 without BOM, and uses Windows PowerShell 5.1 compatible syntax', () => {
  assert.ok(fs.existsSync(SCRIPT_PATH), 'native/input-win.ps1 must exist')
  const buf = fs.readFileSync(SCRIPT_PATH)
  assert.ok(buf.length > 0, 'script must be non-empty')
  assert.notDeepEqual(buf.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]), 'script must not have UTF-8 BOM')

  const src = buf.toString('utf8')
  // Reject PowerShell 7+ only syntax
  assert.doesNotMatch(src, /\?\?=/, 'must not use PS7 null-coalescing assignment')
  assert.doesNotMatch(src, /\s\?\?\s/, 'must not use PS7 null-coalescing operator')
  assert.doesNotMatch(src, /-AsHashtable\b/i, 'must not use PS7 ConvertFrom-Json -AsHashtable')
  assert.doesNotMatch(src, /ForEach-Object\s+-Parallel\b/i, 'must not use PS7 ForEach-Object -Parallel')

  // Basic brace balance sanity check (outside comments)
  const codeLines = src
    .split(/\r?\n/)
    .filter(line => !/^\s*#/.test(line))
    .join('\n')
  const openBraces = (codeLines.match(/\{/g) || []).length
  const closeBraces = (codeLines.match(/\}/g) || []).length
  assert.equal(openBraces, closeBraces, 'braces must be balanced')
})

test('script enforces strict safety boundaries: no global input, focus stealing, or shell execution', () => {
  const src = fs.readFileSync(SCRIPT_PATH, 'utf8')
  const forbidden = [
    /\bSendKeys\b/i,
    /\bSendInput\b/i,
    /\bmouse_event\b/i,
    /\bkeybd_event\b/i,
    /\bSetCursorPos\b/i,
    /\bSetForegroundWindow\b/i,
    /\bShowWindow\b/i,
    /\.SetFocus\s*\(/i,
    /\bWScript\.Shell\b/i,
    /\bInvoke-Expression\b/i,
    /(^|[^\w-])iex(\s|$)/im,
    /\bStart-Process\b/i,
    /\bcmd\.exe\b/i,
    /\buser32\.dll\b/i,
  ]
  for (const re of forbidden) {
    assert.doesNotMatch(src, re, `forbidden API or shell pattern matched: ${re}`)
  }
})

test('script implements UTF-8 JSON stdin/stdout protocol, all targeted UIA actions, and fail-closed errors', () => {
  const src = fs.readFileSync(SCRIPT_PATH, 'utf8')

  // UTF-8 stdin/stdout and single-line JSON output
  assert.match(src, /UTF8Encoding/, 'must configure UTF-8 encoding')
  assert.match(src, /OpenStandardInput/, 'must read UTF-8 JSON from stdin')
  assert.match(src, /ConvertFrom-Json/, 'must parse JSON input')
  assert.match(src, /ConvertTo-Json\s+-Compress/, 'must emit single-line JSON output')

  // UIAutomation assemblies and direct patterns only
  assert.match(src, /Add-Type\s+-AssemblyName\s+UIAutomationClient/)
  assert.match(src, /Add-Type\s+-AssemblyName\s+UIAutomationTypes/)
  assert.match(src, /InvokePattern/)
  assert.match(src, /ValuePattern/)
  assert.match(src, /TryGetCurrentPattern/)
  assert.match(src, /\.Invoke\s*\(\s*\)/)
  assert.match(src, /\.SetValue\s*\(/)
  assert.match(src, /IsReadOnly/)

  // Password exclusion
  assert.match(src, /IsPassword/, 'must check and exclude password fields')

  // Required actions and response fields
  for (const action of ["'list'", "'inspect'", "'click'", "'type'"]) {
    assert.ok(src.includes(action), `must handle action ${action}`)
  }
  assert.match(src, /Get-Command\s+.*Get-StartApps/, 'must check Get-StartApps availability')
  assert.match(src, /\bapps\s*=/, 'list must return apps')
  assert.match(src, /\binstalled\s*=/, 'list must return installed')
  assert.match(src, /\belements\s*=/, 'inspect must return elements')
  assert.match(src, /\bclickable\s*=/, 'inspect elements must include clickable')
  assert.match(src, /\beditable\s*=/, 'inspect elements must include editable')
  assert.match(src, /\bok\s*=\s*\$true/, 'click/type must return ok:true')
  assert.match(src, /\berror\s*=/, 'must fail closed with {error:string}')
})

test('script uses stable SHA-256 lowercase hex IDs, process verification at dispatch, and bounded limits', () => {
  const src = fs.readFileSync(SCRIPT_PATH, 'utf8')

  assert.match(src, /SHA256/i, 'must use SHA-256 hashing')
  assert.match(src, /ToLowerInvariant/, 'must produce lowercase hex hashes')
  assert.match(src, /\^\[0-9a-f\]\{64\}\$/, 'must validate 64-char lowercase hex IDs')
  assert.match(src, /StartTime\.ToUniversalTime\(\)\.Ticks/, 'appId must include process start ticks')
  assert.match(src, /MainModule\.FileName/, 'appId must include process executable path')
  assert.match(src, /GetRuntimeId\s*\(\s*\)/, 'elementId must include UIA RuntimeId')
  assert.match(src, /HasExited/, 'must verify process has not exited at dispatch')

  // Bounded constants
  for (const constant of ['MAX_STDIN_CHARS', 'MAX_APPS', 'MAX_INSTALLED', 'MAX_DEPTH', 'MAX_VISITED', 'MAX_ELEMENTS', 'MAX_TEXT_LEN']) {
    assert.ok(src.includes(`$${constant}`), `must define bound $${constant}`)
  }
})

test('appId and elementId SHA-256 hex contracts are deterministic and detect stale targets', () => {
  const appId = sha256Hex('4242|638700000000000000|c:\\windows\\system32\\notepad.exe')
  assert.match(appId, /^[0-9a-f]{64}$/)
  assert.equal(appId, sha256Hex('4242|638700000000000000|c:\\windows\\system32\\notepad.exe'))

  // Different start ticks (PID reuse) or different exe must produce a different appId
  const reusedPid = sha256Hex('4242|638700000000000001|c:\\windows\\system32\\notepad.exe')
  const diffExe = sha256Hex('4242|638700000000000000|c:\\windows\\system32\\calc.exe')
  assert.notEqual(appId, reusedPid)
  assert.notEqual(appId, diffExe)

  // Element ID combines appId + RuntimeId + role + name
  const elId = sha256Hex(`${appId}|42.1001.7|button|Save`)
  assert.match(elId, /^[0-9a-f]{64}$/)
  assert.notEqual(elId, sha256Hex(`${appId}|42.1001.8|button|Save`))
  assert.notEqual(elId, sha256Hex(`${appId}|42.1001.7|edit|Save`))
  assert.notEqual(elId, sha256Hex(`${appId}|42.1001.7|button|Cancel`))
  assert.notEqual(elId, sha256Hex(`${reusedPid}|42.1001.7|button|Save`))
})

test('Windows UI Automation helper handles discovery and stale requests without sending input',{skip:process.platform!=='win32'},()=>{
 const {spawnSync}=require('node:child_process')
 const run=(payload,expectedStatus)=>{
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-File',SCRIPT_PATH],
   {input:JSON.stringify(payload),encoding:'utf8',timeout:20000})
  assert.ifError(result.error)
  assert.equal(result.status,expectedStatus,result.stderr)
  return JSON.parse(result.stdout)
 }
 const result=run({action:'list'},0)
 assert.ok(Array.isArray(result.apps)&&Array.isArray(result.installed))
 const appId='0'.repeat(64),elementId='1'.repeat(64)
 for(const action of ['inspect','click','type']){
  const denied=run({action,appId,elementId,text:'fixture'},1)
  assert.match(denied.error,/not found or stale/i)
  assert.equal(denied.ok,undefined)
 }
})
