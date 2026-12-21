'use strict'

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

const ALLOWLIST = Object.freeze([
  'background.js',
  'page.js',
  'popup.html',
  'popup.css',
  'popup.js',
])

const TARGETS = Object.freeze([
  Object.freeze({ name: 'chromium', manifest: 'manifest.json' }),
  Object.freeze({ name: 'firefox', manifest: 'manifest.firefox.json' }),
])

const EXPECTED_PERMISSIONS = ['activeTab', 'scripting']

let crcTable
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
      crcTable[i] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function createZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data)
    const deflated = zlib.deflateRawSync(raw)
    const useDeflate = deflated.length < raw.length
    const payload = useDeflate ? deflated : raw
    const method = useDeflate ? 8 : 0
    const crc = crc32(raw)

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x0021, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)
    localParts.push(local, payload)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x0021, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centralParts.push(central)

    offset += local.length + payload.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDir, eocd])
}

function validateManifest(manifest, targetName) {
  if (!manifest || typeof manifest !== 'object') throw Error(`${targetName}: invalid manifest JSON`)
  if (manifest.manifest_version !== 3) throw Error(`${targetName}: manifest_version must be 3`)
  const perms = Array.isArray(manifest.permissions) ? [...manifest.permissions].sort() : []
  if (JSON.stringify(perms) !== JSON.stringify(EXPECTED_PERMISSIONS)) {
    throw Error(`${targetName}: unexpected permissions`)
  }
  if (manifest.host_permissions !== undefined) {
    throw Error(`${targetName}: host_permissions must be omitted`)
  }
  if (targetName === 'chromium') {
    if (manifest.background?.service_worker !== 'background.js' || manifest.background?.type) {
      throw Error('chromium: background must be classic service_worker background.js')
    }
  } else if (targetName === 'firefox') {
    if (JSON.stringify(manifest.background?.scripts) !== JSON.stringify(['page.js', 'background.js'])) {
      throw Error('firefox: background.scripts must be ["page.js","background.js"]')
    }
  }
  const csp = manifest.content_security_policy?.extension_pages || ''
  if (
    !/script-src\s+'self'/.test(csp) ||
    !/connect-src\s+ws:\/\/127\.0\.0\.1:47664(?:\s*;|$)/.test(csp) ||
    /unsafe-inline|unsafe-eval|https?:\/\/|wss:\/\/|\*/i.test(csp)
  ) {
    throw Error(`${targetName}: extension_pages CSP must restrict scripts to 'self' and connect-src to ws://127.0.0.1:47664`)
  }
}

function buildExtension({
  rootDir = path.resolve(__dirname, '..'),
  extensionDir = path.join(rootDir, 'extension'),
  outDir = path.join(rootDir, 'dist', 'browser-extension'),
  packageJsonPath = path.join(rootDir, 'package.json'),
} = {}) {
  if (!fs.existsSync(packageJsonPath)) throw Error(`Missing package.json: ${packageJsonPath}`)
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
  const version = typeof pkg.version === 'string' ? pkg.version.trim() : ''
  if (!/^\d+(\.\d+){0,3}$/.test(version)) {
    throw Error(`Invalid package.json version for browser extension: ${version || '(empty)'}`)
  }

  const missingFiles = []
  for (const target of TARGETS) {
    if (!fs.existsSync(path.join(extensionDir, target.manifest))) missingFiles.push(target.manifest)
  }
  for (const file of ALLOWLIST) {
    if (!fs.existsSync(path.join(extensionDir, file))) missingFiles.push(file)
  }
  if (missingFiles.length) {
    throw Error(`Missing required extension files: ${missingFiles.join(', ')}`)
  }

  fs.mkdirSync(outDir, { recursive: true })
  const targets = {}

  for (const target of TARGETS) {
    const manifestSrc = path.join(extensionDir, target.manifest)
    const manifest = JSON.parse(fs.readFileSync(manifestSrc, 'utf8'))
    manifest.version = version
    validateManifest(manifest, target.name)

    const targetDir = path.join(outDir, target.name)
    fs.rmSync(targetDir, { recursive: true, force: true })
    fs.mkdirSync(targetDir, { recursive: true })

    const manifestText = JSON.stringify(manifest, null, 2) + '\n'
    fs.writeFileSync(path.join(targetDir, 'manifest.json'), manifestText, 'utf8')

    const zipEntries = [{ name: 'manifest.json', data: Buffer.from(manifestText, 'utf8') }]
    for (const file of ALLOWLIST) {
      const data = fs.readFileSync(path.join(extensionDir, file))
      fs.writeFileSync(path.join(targetDir, file), data)
      zipEntries.push({ name: file, data })
    }
    zipEntries.sort((a, b) => a.name.localeCompare(b.name))

    const zipPath = path.join(outDir, `${target.name}.zip`)
    fs.writeFileSync(zipPath, createZipBuffer(zipEntries))
    targets[target.name] = {
      dir: targetDir,
      zip: zipPath,
      files: zipEntries.map(e => e.name),
    }
  }

  return { version, targets }
}

if (require.main === module) {
  const result = buildExtension()
  for (const [name, info] of Object.entries(result.targets)) {
    console.log(`Built ${name} extension v${result.version}: ${info.dir} -> ${info.zip}`)
  }
}

module.exports = { ALLOWLIST, TARGETS, buildExtension, createZipBuffer }
