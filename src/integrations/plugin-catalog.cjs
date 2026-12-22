'use strict'
const {requireClean}=require('../core/credential-guard.cjs')
const crypto = require('node:crypto')
const { definePlugin, parsePluginJSON } = require('./plugin-sdk.cjs')

const MAX_CUSTOM_PLUGINS = 32

function canonicalJSON(value) {
 if (value === null || typeof value !== 'object') return JSON.stringify(value)
 if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']'
 const keys = Object.keys(value).filter(k => value[k] !== undefined).sort()
 return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJSON(value[k])).join(',') + '}'
}

function pluginDigest(manifest) {
 return crypto.createHash('sha256').update(canonicalJSON(manifest), 'utf8').digest('hex')
}

function parseRawPlugin(raw) {
 return typeof raw === 'string' ? parsePluginJSON(raw) : definePlugin(raw)
}

const bundledPlugins = [
 definePlugin({
  id: 'project_docs',
  name: 'Project Docs',
  description: 'Inspect project documentation, README files, and markdown notes read-only.',
  version: '1.0.0',
  tools: [
   {
    name: 'list_root',
    description: 'Browse files and folders at the workspace root.',
    op: 'browse',
    args: { path: '.' }
   },
   {
    name: 'read_readme',
    description: 'Read the workspace README.md file.',
    op: 'read',
    args: { path: 'README.md' }
   },
   {
    name: 'find_markdown',
    description: 'Find markdown documentation files in the workspace.',
    op: 'find_files',
    args: { path: '.', extension: '.md' }
   },
   {
    name: 'search_docs',
    description: 'Search project documentation by meaning.',
    op: 'semantic_search',
    args: { path: '.', query: '$query' }
   }
  ]
 }),
 definePlugin({
  id: 'file_audit',
  name: 'File Audit',
  description: 'Audit workspace structure, duplicate files, metadata, and snapshots read-only.',
  version: '1.0.0',
  tools: [
   {
    name: 'find_duplicates',
    description: 'Find duplicate files across the workspace.',
    op: 'duplicates',
    args: { path: '.' }
   },
   {
    name: 'root_metadata',
    description: 'Inspect metadata for the workspace root folder.',
    op: 'metadata',
    args: { path: '.' }
   },
   {
    name: 'capture_snapshot',
    description: 'Capture a recursive snapshot of file sizes and modified times.',
    op: 'snapshot',
    args: { path: '.' }
   },
   {
    name: 'search_filenames',
    description: 'Search file names across the workspace.',
    op: 'search',
    args: { path: '.', query: '$query', content: false }
   }
  ]
 })
]

class PluginCatalog {
 constructor(data = {}, builtins = []) {
  this._data = data && typeof data === 'object' ? data : {}
  this._builtins = new Map()
  this._custom = new Map()

  for (const raw of Array.isArray(builtins) ? builtins : []) {
   const manifest = definePlugin(raw)
   if (this._builtins.has(manifest.id)) {
    throw new Error(`Duplicate built-in plugin id "${manifest.id}".`)
   }
   this._builtins.set(manifest.id, {
    manifest: structuredClone(manifest),
    builtin: true,
    digest: pluginDigest(manifest)
   })
  }

  const stored = Array.isArray(this._data.plugins) ? this._data.plugins : []
  for (const raw of stored) {
   if (this._custom.size >= MAX_CUSTOM_PLUGINS) break
   try {
    const manifest = parseRawPlugin(raw)
    if (this._builtins.has(manifest.id) || this._custom.has(manifest.id)) continue
    this._custom.set(manifest.id, {
     manifest: structuredClone(manifest),
     builtin: false,
     digest: pluginDigest(manifest)
    })
   } catch {
    // Fail closed: skip invalid stored plugin manifests without crashing startup.
   }
  }
  this._syncData()
 }

 _syncData() {
  this._data.plugins = [...this._custom.values()].map(row => structuredClone(row.manifest))
 }

 _cloneRow(row) {
  return structuredClone(row)
 }

 list() {
  return [...this._builtins.values(), ...this._custom.values()].map(row => this._cloneRow(row))
 }

 get(id) {
  const row = this._builtins.get(id) || this._custom.get(id)
  if (!row) throw new Error(`Plugin "${id}" not found.`)
  return this._cloneRow(row)
 }

 install(raw) {
  const manifest = parseRawPlugin(raw)
  requireClean(manifest)
  if (this._builtins.has(manifest.id)) {
   throw new Error(`Plugin "${manifest.id}" conflicts with a built-in plugin.`)
  }
  if (this._custom.has(manifest.id)) {
   throw new Error(`Plugin "${manifest.id}" is already installed. Remove it before reinstalling.`)
  }
  if (this._custom.size >= MAX_CUSTOM_PLUGINS) {
   throw new Error(`Maximum of ${MAX_CUSTOM_PLUGINS} custom plugins reached.`)
  }
  const row = {
   manifest: structuredClone(manifest),
   builtin: false,
   digest: pluginDigest(manifest)
  }
  this._custom.set(manifest.id, row)
  this._syncData()
  return this._cloneRow(row)
 }

 remove(id) {
  if (this._builtins.has(id)) {
   throw new Error(`Built-in plugin "${id}" cannot be removed.`)
  }
  if (!this._custom.has(id)) {
   throw new Error(`Plugin "${id}" not found.`)
  }
  this._custom.delete(id)
  this._syncData()
  return { removed: true, id }
 }
}

module.exports = { PluginCatalog, bundledPlugins }
