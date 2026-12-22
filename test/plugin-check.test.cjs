'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const CHECK_PATH = path.join(ROOT, 'tools', 'plugin-check.cjs')
const EXAMPLE_PATH = path.join(ROOT, 'examples', 'plugins', 'project_notes.json')
const DOC_PATH = path.join(ROOT, 'docs', 'plugins.md')
const SDK_PATH = path.join(ROOT, 'src', 'integrations', 'plugin-sdk.cjs')

const ID_RE = /^[a-z][a-z0-9_]{0,31}$/
const ALLOWED_OPS = new Set(['browse', 'read', 'metadata', 'duplicates', 'snapshot', 'search', 'find_files', 'semantic_search'])

function fallbackParsePluginJSON(text) {
  const raw = JSON.parse(text)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Plugin must be an object')
  if (!ID_RE.test(raw.id || '')) throw Error('Invalid plugin id')
  if (raw.version !== '1.0.0') throw Error('Invalid plugin version')
  if (!Array.isArray(raw.tools) || raw.tools.length === 0) throw Error('Plugin must define tools')
  for (const tool of raw.tools) {
    if (!ID_RE.test(tool.name || '')) throw Error('Invalid tool name')
    if (!ALLOWED_OPS.has(tool.op)) throw Error('Unsupported op')
    if (!tool.args || typeof tool.args.path !== 'string') throw Error('Tool args.path required')
  }
  return raw
}

function getParser() {
  if (fs.existsSync(SDK_PATH)) return require(SDK_PATH).parsePluginJSON
  return fallbackParsePluginJSON
}

test('examples/plugins/project_notes.json satisfies strict declarative read-only plugin schema', () => {
  assert.ok(fs.existsSync(EXAMPLE_PATH), 'example plugin file must exist')
  const st = fs.lstatSync(EXAMPLE_PATH)
  assert.ok(st.isFile() && !st.isSymbolicLink())
  assert.ok(st.size <= 32 * 1024)

  const text = fs.readFileSync(EXAMPLE_PATH, 'utf8')
  assert.doesNotMatch(text, /https?:\/\/|javascript:|eval\(|Function\(/i)

  const plugin = getParser()(text)
  assert.match(plugin.id, ID_RE)
  assert.equal(plugin.version, '1.0.0')
  assert.ok(typeof plugin.name === 'string' && plugin.name.trim().length > 0)
  assert.ok(typeof plugin.description === 'string' && plugin.description.trim().length > 0)
  assert.ok(Array.isArray(plugin.tools) && plugin.tools.length >= 4)

  const names = new Set()
  for (const tool of plugin.tools) {
    assert.match(tool.name, ID_RE)
    assert.equal(names.has(tool.name), false, `duplicate tool name: ${tool.name}`)
    names.add(tool.name)
    assert.ok(ALLOWED_OPS.has(tool.op), `unexpected op: ${tool.op}`)
    const p = tool.args.path
    assert.equal(typeof p, 'string')
    assert.ok(p === '.' || (!p.startsWith('/') && !p.includes('\\') && !p.split('/').includes('..')))
  }
})

test('plugin-check validates regular bounded files, prints summary, and rejects symlinks/dirs/oversized', t => {
  const { checkPluginFile, formatSummary, MAX_PLUGIN_BYTES } = require(CHECK_PATH)
  assert.equal(MAX_PLUGIN_BYTES, 32 * 1024)

  const parser = getParser()
  const ok = checkPluginFile(EXAMPLE_PATH, { parsePluginJSON: parser })
  const summary = formatSummary(ok)
  assert.match(summary, /project_notes/)
  assert.match(summary, /1\.0\.0/)
  assert.match(summary, /search_notes/)

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-plugin-chk-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

  // Reject directory (non-regular file)
  assert.throws(() => checkPluginFile(tmp, { parsePluginJSON: parser }), /regular file/i)

  // Reject symlink
  const link = path.join(tmp, 'link.json')
  fs.symlinkSync(EXAMPLE_PATH, link)
  assert.throws(() => checkPluginFile(link, { parsePluginJSON: parser }), /symbolic link|symlink|regular file/i)

  // Reject > 32 KiB before calling parser
  const big = path.join(tmp, 'big.json')
  fs.writeFileSync(big, 'a'.repeat(32 * 1024 + 1))
  let called = false
  assert.throws(
    () =>
      checkPluginFile(big, {
        parsePluginJSON: () => {
          called = true
        },
      }),
    /32 KiB/i
  )
  assert.equal(called, false)

  // Reject missing file
  assert.throws(() => checkPluginFile(path.join(tmp, 'missing.json'), { parsePluginJSON: parser }), /not found|read|exist/i)
})

test('plugin-check sanitizes errors and never leaks raw plugin file contents', t => {
  const { checkPluginFile, sanitizeError } = require(CHECK_PATH)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-plugin-err-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const secret = 'TOP_SECRET_MARKER_987654'
  const bad = path.join(tmp, 'bad.json')
  fs.writeFileSync(bad, `{"secret": "${secret}"`)

  let caught
  try {
    checkPluginFile(bad, {
      parsePluginJSON: text => {
        throw Error(`Unexpected token in JSON: ${text}`)
      },
    })
  } catch (err) {
    caught = err
  }
  assert.ok(caught)
  const safe = sanitizeError(caught)
  assert.doesNotMatch(safe, new RegExp(secret))
  assert.doesNotMatch(safe, /\r|\n/)
  assert.ok(safe.length > 0 && safe.length <= 200)
})

test('docs/plugins.md documents catalog import, session-only grants, MCP tools, and no publishing', () => {
  assert.ok(fs.existsSync(DOC_PATH), 'docs/plugins.md must exist')
  const doc = fs.readFileSync(DOC_PATH, 'utf8')
  assert.match(doc, /Plugins & skills → Plugin catalog/i)
  assert.match(doc, /session/i)
  assert.match(doc, /pause/i)
  assert.match(doc, /plugin_list/)
  assert.match(doc, /plugin_run/)
  assert.match(doc, /32\s*KiB/i)
  assert.match(doc, /\$query/)
  assert.match(doc, /no\s+publishing|not\s+publish/i)
})
