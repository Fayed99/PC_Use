'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const CHROMIUM_MANIFEST = path.join(ROOT, 'extension', 'manifest.json')
const FIREFOX_MANIFEST = path.join(ROOT, 'extension', 'manifest.firefox.json')
const BUILD_SCRIPT = path.join(ROOT, 'tools', 'build-extension.cjs')

const EXPECTED_PERMISSIONS = ['activeTab', 'scripting']
const EXPECTED_ALLOWLIST = ['background.js', 'page.js', 'popup.css', 'popup.html', 'popup.js']

function assertCommonManifest(manifest, label) {
  assert.equal(manifest.manifest_version, 3, `${label}: must be MV3`)
  assert.equal(typeof manifest.name, 'string', `${label}: must have name`)
  assert.ok(manifest.name.trim().length > 0, `${label}: name must be non-empty`)
  assert.match(manifest.version, /^\d+(\.\d+){0,3}$/, `${label}: valid extension version`)
  assert.equal(manifest.action?.default_popup, 'popup.html', `${label}: popup must be popup.html`)
  assert.deepEqual([...manifest.permissions].sort(), EXPECTED_PERMISSIONS, `${label}: exact permissions allowlist`)
  assert.equal(manifest.host_permissions, undefined, `${label}: only activeTab can grant site access`)
  assert.equal(manifest.content_scripts, undefined, `${label}: no broad content_scripts`)
  assert.equal(manifest.externally_connectable, undefined, `${label}: no externally_connectable`)
  assert.equal(manifest.web_accessible_resources, undefined, `${label}: no web_accessible_resources`)

  const csp = manifest.content_security_policy?.extension_pages
  assert.equal(typeof csp, 'string', `${label}: must set extension_pages CSP`)
  assert.match(csp, /script-src\s+'self'/, `${label}: CSP must restrict scripts to 'self'`)
  assert.match(csp, /object-src\s+'none'/, `${label}: CSP must forbid objects`)
  assert.match(csp, /connect-src\s+ws:\/\/127\.0\.0\.1:47664(?:\s*;|$)/, `${label}: CSP must allow loopback WebSocket only`)
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:\/\/|wss:\/\/|\*/i, `${label}: CSP must disallow unsafe/remote hosts`)
}

test('extension manifests satisfy MV3 Chromium and Firefox security and structure contracts', () => {
  const chromium = JSON.parse(fs.readFileSync(CHROMIUM_MANIFEST, 'utf8'))
  const firefox = JSON.parse(fs.readFileSync(FIREFOX_MANIFEST, 'utf8'))

  assertCommonManifest(chromium, 'chromium')
  assert.deepEqual(chromium.background, { service_worker: 'background.js' })

  assertCommonManifest(firefox, 'firefox')
  assert.deepEqual(firefox.background, { scripts: ['page.js', 'background.js'] })
  assert.equal(typeof firefox.browser_specific_settings?.gecko?.id, 'string')
  assert.ok(firefox.browser_specific_settings.gecko.id.length > 0)
})

test('build-extension copies only allowlist + manifest, stamps package.json version, and zips cleanly in fixtures', t => {
  const { buildExtension, ALLOWLIST } = require(BUILD_SCRIPT)
  assert.deepEqual([...ALLOWLIST].sort(), EXPECTED_ALLOWLIST)

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-ext-build-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const extDir = path.join(tmp, 'extension')
  const outDir = path.join(tmp, 'dist', 'browser-extension')
  fs.mkdirSync(extDir, { recursive: true })
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'pc-use', version: '1.2.3' }))
  fs.copyFileSync(CHROMIUM_MANIFEST, path.join(extDir, 'manifest.json'))
  fs.copyFileSync(FIREFOX_MANIFEST, path.join(extDir, 'manifest.firefox.json'))

  for (const file of EXPECTED_ALLOWLIST) {
    fs.writeFileSync(path.join(extDir, file), `/* fixture ${file} */\n`)
  }
  // Extra unlisted file must NOT be copied into output or ZIP
  fs.writeFileSync(path.join(extDir, 'secret-notes.txt'), 'do not ship')
  // Pre-existing stale file in output dir must be cleaned
  fs.mkdirSync(path.join(outDir, 'chromium'), { recursive: true })
  fs.writeFileSync(path.join(outDir, 'chromium', 'stale.js'), 'old')

  const result = buildExtension({
    rootDir: tmp,
    extensionDir: extDir,
    outDir,
    packageJsonPath: path.join(tmp, 'package.json'),
  })

  assert.equal(result.version, '1.2.3')
  const expectedFiles = [...EXPECTED_ALLOWLIST, 'manifest.json'].sort()

  for (const target of ['chromium', 'firefox']) {
    const info = result.targets[target]
    assert.equal(info.dir, path.join(outDir, target))
    assert.ok(fs.existsSync(info.dir), `${target} output dir exists`)
    assert.ok(fs.existsSync(info.zip), `${target} zip exists`)
    assert.deepEqual(fs.readdirSync(info.dir).sort(), expectedFiles)
    assert.equal(fs.existsSync(path.join(info.dir, 'secret-notes.txt')), false)
    assert.equal(fs.existsSync(path.join(info.dir, 'stale.js')), false)

    const builtManifest = JSON.parse(fs.readFileSync(path.join(info.dir, 'manifest.json'), 'utf8'))
    assert.equal(builtManifest.version, '1.2.3')
    if (target === 'chromium') {
      assert.deepEqual(builtManifest.background, { service_worker: 'background.js' })
    } else {
      assert.deepEqual(builtManifest.background, { scripts: ['page.js', 'background.js'] })
    }

    // Verify ZIP magic bytes and contents via Python zipfile when available
    const zipBuf = fs.readFileSync(info.zip)
    assert.equal(zipBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04')
    try {
      const pyOut = execFileSync(
        'python3',
        [
          '-c',
          'import sys, zipfile, json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps({"names": sorted(z.namelist()), "version": json.loads(z.read("manifest.json"))["version"]}))',
          info.zip,
        ],
        { encoding: 'utf8' }
      )
      const parsed = JSON.parse(pyOut)
      assert.deepEqual(parsed.names, expectedFiles)
      assert.equal(parsed.version, '1.2.3')
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }
})

test('build-extension fails closed when required allowlist files or manifests are missing', t => {
  const { buildExtension } = require(BUILD_SCRIPT)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-ext-missing-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const extDir = path.join(tmp, 'extension')
  const outDir = path.join(tmp, 'dist', 'browser-extension')
  fs.mkdirSync(extDir, { recursive: true })
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'pc-use', version: '0.5.6' }))
  fs.copyFileSync(CHROMIUM_MANIFEST, path.join(extDir, 'manifest.json'))
  fs.copyFileSync(FIREFOX_MANIFEST, path.join(extDir, 'manifest.firefox.json'))
  // Only create 2 of the 5 allowlisted files
  fs.writeFileSync(path.join(extDir, 'background.js'), '// bg')
  fs.writeFileSync(path.join(extDir, 'popup.html'), '<html></html>')

  assert.throws(
    () =>
      buildExtension({
        rootDir: tmp,
        extensionDir: extDir,
        outDir,
        packageJsonPath: path.join(tmp, 'package.json'),
      }),
    /Missing required extension files:.*page\.js.*popup\.css.*popup\.js/
  )
  assert.equal(fs.existsSync(path.join(outDir, 'chromium.zip')), false)
  assert.equal(fs.existsSync(path.join(outDir, 'firefox.zip')), false)

  // Missing Firefox manifest fails closed too
  for (const file of ['page.js', 'popup.css', 'popup.js']) {
    fs.writeFileSync(path.join(extDir, file), `// ${file}`)
  }
  fs.unlinkSync(path.join(extDir, 'manifest.firefox.json'))
  assert.throws(
    () =>
      buildExtension({
        rootDir: tmp,
        extensionDir: extDir,
        outDir,
        packageJsonPath: path.join(tmp, 'package.json'),
      }),
    /manifest\.firefox\.json/
  )
})
