'use strict'
const crypto = require('node:crypto')
const defaultFiles = require('../files/files.cjs')

const MAX_CHECKPOINTS = 8
const MAX_CHECKPOINT_BYTES = 2 * 1024 * 1024
const MAX_FILE_BYTES = 1024 * 1024
const MAX_ENTRIES = 256
const MAX_DEPTH = 12

const SENSITIVE_NAMES = new Set([
 '.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config', '.local', '.git',
 '.codex', '.azure', '.npmrc', '.netrc', '.password-store', 'appdata',
 'keychains', 'credentials', 'id_rsa', 'id_ed25519', 'node_modules'
])

function isSafeRelPath(value) {
 if (typeof value !== 'string' || !value || value.length > 4096) return false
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

function toMetadata(cp) {
 return {
  key: cp.key,
  workspace: cp.workspace,
  name: cp.name,
  time: cp.time,
  files: cp.files.size,
  skipped: cp.skipped
 }
}

class Checkpoints {
 constructor(deps = {}) {
  this._helper = typeof deps.helper === 'function' ? deps.helper : defaultFiles.helper
  this._store = new Map()
 }

 async _browseAll(w, dirRel) {
  const all = []
  let offset = 0
  for (;;) {
   const page = await this._helper(w, { op: 'browse', path: dirRel, offset })
   const items = Array.isArray(page?.items) ? page.items : []
   all.push(...items)
   if (!page?.partial || !items.length || all.length > MAX_ENTRIES) break
   offset += items.length
  }
  return all
 }

 async capture(w) {
  if (!w || typeof w.id !== 'string' || typeof w.root !== 'string' || typeof w.identity !== 'string') {
   throw new Error('A valid workspace is required.')
  }
  const ws = { id: w.id, name: String(w.name || ''), root: w.root, identity: w.identity }
  const files = new Map()
  let entriesVisited = 0
  let totalBytes = 0
  let skipped = 0

  const walk = async (dirRel, depth) => {
   const items = await this._browseAll(ws, dirRel)
   for (const item of items) {
    if (!item || typeof item.path !== 'string' || !isSafeRelPath(item.path) || isSensitiveRelPath(item.path)) {
     skipped++
     continue
    }
    if (entriesVisited >= MAX_ENTRIES) {
     skipped++
     continue
    }
    entriesVisited++
    if (item.folder) {
     if (depth >= MAX_DEPTH) {
      skipped++
      continue
     }
     try {
      await walk(item.path, depth + 1)
     } catch {
      skipped++
     }
     continue
    }
    const size = typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0
    if (size > MAX_FILE_BYTES || totalBytes + size > MAX_CHECKPOINT_BYTES) {
     skipped++
     continue
    }
    try {
     const res = await this._helper(ws, { op: 'read', path: item.path })
     if (typeof res?.text !== 'string' || typeof res?.version !== 'string') {
      skipped++
      continue
     }
     const bytes = Buffer.byteLength(res.text, 'utf8')
     if (bytes > MAX_FILE_BYTES || totalBytes + bytes > MAX_CHECKPOINT_BYTES) {
      skipped++
      continue
     }
     files.set(item.path, { text: res.text, version: res.version })
     totalBytes += bytes
    } catch {
     skipped++
    }
   }
  }

  await walk('.', 0)

  const cp = {
   key: crypto.randomUUID(),
   workspace: ws.id,
   name: ws.name,
   w: ws,
   time: Date.now(),
   files,
   skipped
  }
  while (this._store.size >= MAX_CHECKPOINTS) {
   this._store.delete(this._store.keys().next().value)
  }
  this._store.set(cp.key, cp)
  return toMetadata(cp)
 }

 list() {
  return [...this._store.values()].map(toMetadata)
 }

 async review(key) {
  const cp = this._store.get(key)
  if (!cp) throw new Error('Checkpoint not found.')
  const changed = []
  for (const [filePath, saved] of cp.files) {
   if (this._store.get(key) !== cp) throw new Error('Checkpoint no longer available.')
   try {
    const current = await this._helper(cp.w, { op: 'read', path: filePath })
    if (typeof current?.text !== 'string' || typeof current?.version !== 'string') continue
    if (current.text !== saved.text) {
     changed.push({ path: filePath, version: current.version })
    }
   } catch {
    // Skip deleted, binary, symlinked, or otherwise unsupported files.
   }
  }
  if (this._store.get(key) !== cp) throw new Error('Checkpoint no longer available.')
  return changed
 }

 async restore(key, filePath, version) {
  const cp = this._store.get(key)
  if (!cp) throw new Error('Checkpoint not found.')
  if (!isSafeRelPath(filePath) || isSensitiveRelPath(filePath)) {
   throw new Error('Invalid file path.')
  }
  if (typeof version !== 'string' || version.length !== 64) {
   throw new Error('A valid reviewed version is required.')
  }
  const saved = cp.files.get(filePath)
  if (!saved) throw new Error('File is not in this checkpoint.')

  // Verify the file still exists as supported UTF-8 text and matches the reviewed version.
  const current = await this._helper(cp.w, { op: 'read', path: filePath })
  if (current?.version !== version) {
   throw new Error('Version conflict. Review the checkpoint again before restoring.')
  }
  if (this._store.get(key) !== cp) {
   throw new Error('Checkpoint no longer available.')
  }
  if (current.text === saved.text) {
   return { restored: false, key, workspace: cp.workspace, path: filePath }
  }

  await this._helper(cp.w, { op: 'write', path: filePath, version, text: saved.text })
  return { restored: true, key, workspace: cp.workspace, path: filePath }
 }

 forget(key) {
  return this._store.delete(key)
 }

 removeWorkspace(workspaceId) {
  let removed = 0
  for (const [key, cp] of this._store) {
   if (cp.workspace === workspaceId) {
    this._store.delete(key)
    removed++
   }
  }
  return removed
 }
}

module.exports = { Checkpoints }
