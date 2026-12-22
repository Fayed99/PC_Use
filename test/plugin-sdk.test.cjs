'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')

const { definePlugin, resolveTool, parsePluginJSON } = require('../src/integrations/plugin-sdk.cjs')

function makeValidPlugin(overrides = {}) {
  return {
    id: 'repo_inspector',
    name: 'Repo Inspector',
    version: '1.2.3',
    description: 'Read-only project inspection helpers.',
    tools: [
      { name: 'list_root', description: 'List root entries', op: 'browse', args: { path: '.', offset: 0 } },
      { name: 'read_readme', description: 'Read README', op: 'read', args: { path: 'README.md' } },
      { name: 'meta_pkg', description: 'Package metadata', op: 'metadata', args: { path: 'package.json' } },
      { name: 'find_dups', description: 'Find duplicates', op: 'duplicates', args: { path: 'docs' } },
      { name: 'snap_src', description: 'Snapshot src', op: 'snapshot', args: { path: 'src' } },
      { name: 'search_todos', description: 'Fixed TODO search', op: 'search', args: { path: '.', query: 'TODO', content: true } },
      { name: 'search_dyn', description: 'Dynamic search', op: 'search', args: { path: 'src', query: '$query', offset: 10 } },
      { name: 'find_md', description: 'Find markdown', op: 'find_files', args: { path: 'docs', extension: '.md', minBytes: 10, maxBytes: 4096, query: '$query' } },
      { name: 'sem_search', description: 'Semantic search', op: 'semantic_search', args: { path: '.', query: '$query' } },
    ],
    ...overrides,
  }
}

test('definePlugin and parsePluginJSON accept valid declarative read-only plugins', () => {
  const raw = makeValidPlugin()
  const plugin = definePlugin(raw)
  a.equal(plugin.id, 'repo_inspector')
  a.equal(plugin.version, '1.2.3')
  a.equal(plugin.tools.length, 9)

  const fromJson = parsePluginJSON(JSON.stringify(raw))
  a.deepEqual(fromJson, plugin)
})

test('resolveTool enforces $query placeholder vs empty input and returns immutable safe copy without workspace', () => {
  const plugin = definePlugin(makeValidPlugin())

  // Fixed-args tool requires strictly {}
  const r1 = resolveTool(plugin, 'read_readme')
  a.deepEqual(r1, { op: 'read', args: { path: 'README.md' } })
  a.equal('workspace' in r1.args, false)
  a.ok(Object.isFrozen(r1))
  a.ok(Object.isFrozen(r1.args))

  a.throws(() => resolveTool(plugin, 'read_readme', { query: 'extra' }), /input|empty/i)
  a.throws(() => resolveTool(plugin, 'search_todos', { query: 'override' }), /input|empty/i)
  a.throws(() => resolveTool(plugin, 'read_readme', { path: 'other' }), /input|empty/i)

  // Placeholder $query tool requires strictly { query: string }
  const r2 = resolveTool(plugin, 'search_dyn', { query: 'auth' })
  a.deepEqual(r2, { op: 'search', args: { path: 'src', query: 'auth', offset: 10 } })
  a.equal('workspace' in r2.args, false)

  const r3 = resolveTool(plugin, 'find_md', { query: 'guide' })
  a.deepEqual(r3, { op: 'find_files', args: { path: 'docs', extension: '.md', minBytes: 10, maxBytes: 4096, query: 'guide' } })

  a.throws(() => resolveTool(plugin, 'search_dyn', {}), /query/i)
  a.throws(() => resolveTool(plugin, 'search_dyn', { query: '' }), /query/i)
  a.throws(() => resolveTool(plugin, 'search_dyn', { query: 'ok', path: 'evil' }), /unexpected|unrecognized|query/i)
  a.throws(() => resolveTool(plugin, 'search_dyn', { query: 'ok', workspace: 'w1' }), /unexpected|unrecognized|query/i)
  a.throws(() => resolveTool(plugin, 'missing_tool', {}), /not found|unknown/i)
})

test('rejects privilege escalation ops, forbidden manifest fields, and extra args', () => {
  const forbiddenOps = [
    'write', 'modify', 'delete', 'create', 'copy_file', 'move_file',
    'execute_command', 'terminal_start', 'input', 'desktop', 'browser',
    'schedule', 'upload_binary', 'compress_zip', 'extract_zip',
  ]
  for (const op of forbiddenOps) {
    a.throws(
      () => definePlugin(makeValidPlugin({
        tools: [{ name: 'bad_op', description: 'Escalation', op, args: { path: '.' } }],
      })),
      /invalid|op/i
    )
  }

  for (const field of ['workspace', 'permissions', 'code', 'command', 'url', 'templates']) {
    a.throws(() => definePlugin(makeValidPlugin({ [field]: 'x' })), /unrecognized|unexpected/i)
  }

  // Extra workspace field inside tool args rejected
  a.throws(
    () => definePlugin(makeValidPlugin({
      tools: [{ name: 'bad_args', description: 'Extra arg', op: 'read', args: { path: '.', workspace: 'w1' } }],
    })),
    /unrecognized|unexpected/i
  )
})

test('rejects path traversal, absolute paths, Windows paths, and non-portable paths', () => {
  const badPaths = [
    '',
    '..',
    '../secret',
    'a/../b',
    './a',
    '/etc/passwd',
    'docs/',
    'a//b',
    'C:\\Windows',
    'a\\b',
    'file.txt:ads',
    'bad\x00path',
  ]
  for (const bad of badPaths) {
    a.throws(
      () => definePlugin(makeValidPlugin({
        tools: [{ name: 'bad_path', description: 'Bad path', op: 'read', args: { path: bad } }],
      })),
      /path/i,
      `Expected path "${bad}" to be rejected`
    )
  }
})

test('enforces id/name regex, x.y.z version, no markup/control chars, max 16 unique tools, and 32 KiB pre-parse cap', () => {
  for (const id of ['BadId', '1abc', 'a-b', '_abc', 'a'.repeat(33)]) {
    a.throws(() => definePlugin(makeValidPlugin({ id })), /id/i)
  }
  for (const version of ['1.0', 'v1.0.0', '1.0.0-rc1', '01.0.0']) {
    a.throws(() => definePlugin(makeValidPlugin({ version })), /version/i)
  }
  a.throws(() => definePlugin(makeValidPlugin({ name: '<script>x</script>' })), /name|markup/i)
  a.throws(() => definePlugin(makeValidPlugin({ description: 'line1\nline2' })), /description|control/i)

  // Duplicate tool names
  a.throws(
    () => definePlugin(makeValidPlugin({
      tools: [
        { name: 'dup_tool', description: 'One', op: 'read', args: { path: 'a' } },
        { name: 'dup_tool', description: 'Two', op: 'read', args: { path: 'b' } },
      ],
    })),
    /unique|duplicate/i
  )

  // More than 16 tools
  const seventeen = Array.from({ length: 17 }, (_, i) => ({
    name: `tool_${i}`,
    description: `Tool ${i}`,
    op: 'read',
    args: { path: `f${i}.txt` },
  }))
  a.throws(() => definePlugin(makeValidPlugin({ tools: seventeen })), /16|max|too_big/i)

  // >32 KiB JSON rejected BEFORE JSON.parse (even if invalid JSON!)
  const oversized = '{' + ' '.repeat(32 * 1024 + 10)
  a.throws(() => parsePluginJSON(oversized), /32 KiB|size|limit/i)
})

test('rejects prototype pollution keys in JSON manifest and resolveTool input', () => {
  const pollutedJson = '{"id":"safe_one","name":"Safe","version":"1.0.0","description":"Desc","__proto__":{"polluted":true},"tools":[{"name":"t1","description":"Read","op":"read","args":{"path":"."}}]}'
  a.throws(() => parsePluginJSON(pollutedJson), /forbidden|prototype|pollut/i)
  a.equal(({}).polluted, undefined)

  const nestedPolluted = '{"id":"safe_one","name":"Safe","version":"1.0.0","description":"Desc","tools":[{"name":"t1","description":"Read","op":"read","args":{"path":".","constructor":{"prototype":{"x":1}}}}]}'
  a.throws(() => parsePluginJSON(nestedPolluted), /forbidden|prototype|pollut/i)

  const plugin = definePlugin(makeValidPlugin())
  const badInput = JSON.parse('{"query":"ok","__proto__":{"polluted":true}}')
  a.throws(() => resolveTool(plugin, 'search_dyn', badInput), /forbidden|prototype|pollut|unexpected/i)
  a.equal(({}).polluted, undefined)
})
