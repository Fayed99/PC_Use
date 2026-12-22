'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const { newerVersion, pickAsset, parseReleaseTagFromUrl, checkForUpdate } = require('../src/core/updates.cjs')

test('newerVersion compares semantic versions accurately', () => {
  a.equal(newerVersion('0.5.50', '0.5.49'), true)
  a.equal(newerVersion('v0.6.0', '0.5.49'), true)
  a.equal(newerVersion('0.5.49', '0.5.49'), false)
  a.equal(newerVersion('0.5.48', '0.5.49'), false)
})

test('pickAsset selects platform installers and skips browser extension zips on macOS', () => {
  const assets = [
    { name: 'PC-Use-Chromium.zip', browser_download_url: 'https://github.com/Fayed99/PC_Use/releases/download/v0.5.50/PC-Use-Chromium.zip' },
    { name: 'PC-Use-Firefox.zip', browser_download_url: 'https://github.com/Fayed99/PC_Use/releases/download/v0.5.50/PC-Use-Firefox.zip' },
    { name: 'PC-Use-linux-x64.AppImage', browser_download_url: 'https://github.com/Fayed99/PC_Use/releases/download/v0.5.50/PC-Use-linux-x64.AppImage' },
    { name: 'PC-Use-Setup-x64.exe', browser_download_url: 'https://github.com/Fayed99/PC_Use/releases/download/v0.5.50/PC-Use-Setup-x64.exe' },
    { name: 'PC-Use-mac-arm64.zip', browser_download_url: 'https://github.com/Fayed99/PC_Use/releases/download/v0.5.50/PC-Use-mac-arm64.zip' },
  ]
  a.match(pickAsset(assets, 'linux'), /AppImage$/)
  a.match(pickAsset(assets, 'win32'), /\.exe$/)
  a.match(pickAsset(assets, 'darwin'), /mac-arm64\.zip$/)
})

test('checkForUpdate falls back to GitHub web redirect when REST API is rate-limited (403)', async () => {
  const calls = []
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts?.method || 'GET' })
    if (url.startsWith('https://api.github.com/')) {
      return { ok: false, status: 403 }
    }
    return {
      ok: false,
      status: 302,
      headers: { get: k => (k.toLowerCase() === 'location' ? 'https://github.com/Fayed99/PC_Use/releases/tag/v0.5.50' : null) },
    }
  }
  const info = await checkForUpdate({ current: '0.5.49', fetchImpl })
  a.equal(calls.length, 2)
  a.equal(info.available, true)
  a.equal(info.latest, '0.5.50')
  a.equal(info.releaseUrl, 'https://github.com/Fayed99/PC_Use/releases/tag/v0.5.50')
  a.equal(info.downloadUrl, 'https://github.com/Fayed99/PC_Use/releases/tag/v0.5.50')
  a.ok(info.checkedAt > 0)

  const same = await checkForUpdate({ current: '0.5.50', fetchImpl })
  a.equal(same.available, false)
  a.equal(same.latest, '0.5.50')
})

test('parseReleaseTagFromUrl rejects foreign origins and malformed tags', () => {
  a.equal(parseReleaseTagFromUrl('https://evil.example/Fayed99/PC_Use/releases/tag/v9.9.9'), null)
  a.equal(parseReleaseTagFromUrl('https://github.com/Fayed99/PC_Use/releases/tag/not-a-version'), null)
  a.equal(parseReleaseTagFromUrl('https://github.com/Fayed99/PC_Use/releases/tag/v0.5.50').latest, '0.5.50')
})
