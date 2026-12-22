'use strict'
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const defaultFiles = require('../files/files.cjs')

const MAX_ENTRIES = 1024
const MAX_DEPTH = 16
const MAX_FILE_BYTES = 4 * 1024 * 1024
const CHUNK_BYTES = 4 * 1024 * 1024

const SENSITIVE_NAMES = new Set([
 '.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config', '.local', '.git',
 '.codex', '.azure', '.npmrc', '.netrc', '.password-store', 'appdata',
 'keychains', 'credentials', 'pc-use-relay.json', 'id_rsa', 'id_ed25519', 'node_modules'
])

function checkAbort(signal) {
 if (signal?.aborted) throw new Error('Source staging cancelled.')
}

function isSafeRelPath(value, allowDot = false) {
 if (typeof value !== 'string' || !value || value.length > 4096) return false
 if (allowDot && value === '.') return true
 if (value.startsWith('/') || value.endsWith('/') || /[\\:\x00\r\n]/.test(value)) return false
 for (const part of value.split('/')) {
  if (!part || part === '.' || part === '..') return false
 }
 return true
}

function isSensitiveRelPath(rel) {
 for (const seg of rel.split('/')) {
  const n = seg.toLowerCase()
  if (
   SENSITIVE_NAMES.has(n) ||
   n.startsWith('.env') ||
   n.startsWith('.folderport-') ||
   n.startsWith('.trash-') ||
   n.endsWith('.pem') ||
   n.endsWith('.key')
  ) {
   return true
  }
 }
 return false
}

function isInsideDir(candidate, parent) {
 const rel = path.relative(parent, candidate)
 return !rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

async function chmodSafe(target, mode) {
 if (process.platform !== 'win32') {
  await fs.promises.chmod(target, mode)
 }
}

async function browseAll(runHelper, w, dirRel, signal) {
 const all = []
 let offset = 0
 for (;;) {
  checkAbort(signal)
  const page = await runHelper(w, { op: 'browse', path: dirRel, offset })
  const items = Array.isArray(page?.items) ? page.items : []
  all.push(...items)
  if (!page?.partial) break
  if (!items.length) {
   throw new Error(`Source directory listing was truncated at "${dirRel}".`)
  }
  offset += items.length
  if (all.length > MAX_ENTRIES) {
   throw new Error(`Source directory exceeds the ${MAX_ENTRIES} entry limit.`)
  }
 }
 return all
}

async function readFileViaHelper(runHelper, w, rel, expectedSize, signal) {
 if (expectedSize > MAX_FILE_BYTES) {
  throw new Error(`File "${rel}" exceeds the 4 MiB per-file staging limit.`)
 }
 if (expectedSize === 0) return Buffer.alloc(0)
 const chunks = []
 let offset = 0
 for (;;) {
  checkAbort(signal)
  const res = await runHelper(w, {
   op: 'read_binary',
   path: rel,
   offset,
   length: Math.min(CHUNK_BYTES, MAX_FILE_BYTES - offset)
  })
  if (typeof res?.base64 !== 'string') {
   throw new Error(`Unable to read file "${rel}" for staging.`)
  }
  const buf = Buffer.from(res.base64, 'base64')
  if (typeof res.length === 'number' && buf.length !== res.length) {
   throw new Error(`File "${rel}" was truncated during staging.`)
  }
  if (typeof res.sha256 === 'string') {
   const digest = crypto.createHash('sha256').update(buf).digest('hex')
   if (digest !== res.sha256) {
    throw new Error(`File "${rel}" failed integrity verification during staging.`)
   }
  }
  chunks.push(buf)
  offset += buf.length
  if (offset > MAX_FILE_BYTES) {
   throw new Error(`File "${rel}" exceeds the 4 MiB per-file staging limit.`)
  }
  if (res.eof) break
  if (buf.length === 0) {
   throw new Error(`File "${rel}" was truncated during staging.`)
  }
 }
 return Buffer.concat(chunks)
}

async function detectExecutable(runHelper, w, rel, state) {
 if (!state.metadataSupported) return false
 try {
  const meta = await runHelper(w, { op: 'metadata', path: rel })
  if (typeof meta?.permissions === 'string') {
   const perm = parseInt(meta.permissions, 8)
   return Number.isFinite(perm) && (perm & 0o111) !== 0
  }
 } catch {
  state.metadataSupported = false
 }
 return false
}

async function stageSource(w, cwd = '.', storageMB = 128, signal, deps = {}) {
 if (!w || typeof w.root !== 'string' || typeof w.identity !== 'string') {
  throw new Error('A valid workspace is required.')
 }
 const baseCwd = cwd === '' || cwd == null ? '.' : cwd
 if (!isSafeRelPath(baseCwd, true)) {
  throw new Error('Invalid source directory path.')
 }
 if (typeof storageMB !== 'number' || !Number.isFinite(storageMB) || storageMB < 16 || storageMB > 2048) {
  throw new Error('storageMB must be between 16 and 2048.')
 }
 checkAbort(signal)

 const runHelper = typeof deps.helper === 'function' ? deps.helper : defaultFiles.helper
 const maxTotalBytes = Math.floor(Math.min(storageMB / 2, 64) * 1024 * 1024)

 // Validate target directory exists and is accessible via Go helper before creating temp dir.
 const rootEntries = await browseAll(runHelper, w, baseCwd, signal)

 const outer = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pc-use-src-'))
 let cleaned = false
 const cleanup = async () => {
  if (cleaned) return
  cleaned = true
  await fs.promises.rm(outer, { recursive: true, force: true, maxRetries: 3 })
 }

 try {
  const outerReal = await fs.promises.realpath(outer)
  if (isInsideDir(outerReal, w.root)) {
   throw new Error('Temporary staging directory must be outside the workspace.')
  }
  await chmodSafe(outer, 0o700)
  const source = path.join(outer, 'work')
  await fs.promises.mkdir(source, { mode: 0o755 })
  await chmodSafe(source, 0o755)

  let entriesCount = 0
  let totalBytes = 0
  let skipped = 0
  const metaState = { metadataSupported: true }

  const toStageRel = wsRel => {
   if (baseCwd === '.') return wsRel
   const prefix = baseCwd + '/'
   if (!wsRel.startsWith(prefix)) {
    throw new Error(`Unexpected path "${wsRel}" outside "${baseCwd}".`)
   }
   return wsRel.slice(prefix.length)
  }

  async function processEntries(items, depth) {
   for (const item of items) {
    checkAbort(signal)
    if (!item || typeof item.path !== 'string' || !isSafeRelPath(item.path, false)) {
     throw new Error('Unsupported or invalid entry path returned from workspace.')
    }
    if (isSensitiveRelPath(item.path)) {
     skipped++
     continue
    }
    const rel = toStageRel(item.path)
    if (!isSafeRelPath(rel, false)) {
     throw new Error(`Invalid relative staged path "${rel}".`)
    }
    entriesCount++
    if (entriesCount > MAX_ENTRIES) {
     throw new Error(`Source directory exceeds the ${MAX_ENTRIES} entry limit.`)
    }
    const targetPath = path.join(source, ...rel.split('/'))
    if (item.folder) {
     if (depth >= MAX_DEPTH) {
      throw new Error(`Source directory exceeds maximum depth of ${MAX_DEPTH}.`)
     }
     await fs.promises.mkdir(targetPath, { mode: 0o755 })
     await chmodSafe(targetPath, 0o755)
     const children = await browseAll(runHelper, w, item.path, signal)
     await processEntries(children, depth + 1)
    } else {
     const size = typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0
     if (size > MAX_FILE_BYTES) {
      throw new Error(`File "${item.path}" exceeds the 4 MiB per-file staging limit.`)
     }
     if (totalBytes + size > maxTotalBytes) {
      throw new Error(`Source directory exceeds the ${Math.floor(maxTotalBytes / (1024 * 1024))} MiB staging size limit.`)
     }
     const data = await readFileViaHelper(runHelper, w, item.path, size, signal)
     if (totalBytes + data.length > maxTotalBytes) {
      throw new Error(`Source directory exceeds the ${Math.floor(maxTotalBytes / (1024 * 1024))} MiB staging size limit.`)
     }
     const isExec = await detectExecutable(runHelper, w, item.path, metaState)
     const fileMode = isExec ? 0o755 : 0o644
     await fs.promises.writeFile(targetPath, data, { flag: 'wx', mode: fileMode })
     await chmodSafe(targetPath, fileMode)
     totalBytes += data.length
    }
   }
  }

  await processEntries(rootEntries, 0)
  checkAbort(signal)
  return { source, cleanup, skipped }
 } catch (err) {
  await cleanup().catch(() => {})
  throw err
 }
}

module.exports = { stageSource }
