'use strict'

const fs = require('node:fs')

const MAX_PLUGIN_BYTES = 32 * 1024

function sanitizeError(err) {
  if (!err) return 'Plugin validation failed.'
  if (err.name === 'SyntaxError' || /Unexpected token|in JSON|Expected property name/i.test(String(err.message || ''))) {
    return 'Invalid JSON syntax in plugin file.'
  }
  let msg = String(err.message || 'Plugin validation failed.')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\{[^}]*\}?/g, '[redacted]')
    .replace(/\[[^\]]*\]?/g, '[redacted]')
    .replace(/"[^"]*"?/g, '[redacted]')
    .replace(/'[^']*'?/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!msg) msg = 'Plugin validation failed.'
  if (msg.length > 180) msg = msg.slice(0, 177) + '...'
  return msg
}

function readBoundedRegularFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
    throw Error('Provide a valid plugin file path.')
  }
  let lstat
  try {
    lstat = fs.lstatSync(filePath)
  } catch (err) {
    if (err && err.code === 'ENOENT') throw Error('Plugin file not found.')
    throw Error('Unable to read plugin file.')
  }
  if (lstat.isSymbolicLink()) {
    throw Error('Plugin file must not be a symbolic link.')
  }
  if (!lstat.isFile()) {
    throw Error('Plugin path must be a regular file.')
  }
  if (lstat.size > MAX_PLUGIN_BYTES) {
    throw Error('Plugin file exceeds 32 KiB limit.')
  }

  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
  let fd
  try {
    fd = fs.openSync(filePath, flags)
    const fstat = fs.fstatSync(fd)
    if (!fstat.isFile()) throw Error('Plugin path must be a regular file.')
    if (fstat.size > MAX_PLUGIN_BYTES) throw Error('Plugin file exceeds 32 KiB limit.')

    const buf = Buffer.alloc(MAX_PLUGIN_BYTES + 1)
    let offset = 0
    while (offset < buf.length) {
      const n = fs.readSync(fd, buf, offset, buf.length - offset, offset)
      if (n <= 0) break
      offset += n
    }
    if (offset > MAX_PLUGIN_BYTES) {
      throw Error('Plugin file exceeds 32 KiB limit.')
    }
    return buf.subarray(0, offset).toString('utf8')
  } catch (err) {
    if (err && err.code === 'ELOOP') throw Error('Plugin file must not be a symbolic link.')
    if (err && /Plugin (file|path)/.test(String(err.message || ''))) throw err
    throw Error('Unable to read plugin file.')
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {}
    }
  }
}

function checkPluginFile(filePath, opts = {}) {
  const text = readBoundedRegularFile(filePath)
  const parse = opts.parsePluginJSON || (raw => require('../src/integrations/plugin-sdk.cjs').parsePluginJSON(raw))
  try {
    return parse(text)
  } catch (err) {
    throw Error(sanitizeError(err))
  }
}

function formatSummary(plugin) {
  const lines = [
    `Plugin: ${plugin.name} (${plugin.id}) v${plugin.version}`,
    `Description: ${plugin.description}`,
    `Tools (${plugin.tools.length}):`,
  ]
  for (const tool of plugin.tools) {
    const usesQuery = tool.args && tool.args.query === '$query'
    const suffix = usesQuery ? ' [accepts query]' : ''
    lines.push(`  - ${tool.name} (${tool.op}, path=${tool.args.path})${suffix}: ${tool.description}`)
  }
  return lines.join('\n')
}

if (require.main === module) {
  const args = process.argv.slice(2)
  if (args.length !== 1) {
    process.stderr.write('Usage: node tools/plugin-check.cjs <path/to/plugin.json>\n')
    process.exit(1)
  }
  try {
    const plugin = checkPluginFile(args[0])
    process.stdout.write(formatSummary(plugin) + '\n')
  } catch (err) {
    process.stderr.write(`Error: ${sanitizeError(err)}\n`)
    process.exit(1)
  }
}

module.exports = { MAX_PLUGIN_BYTES, checkPluginFile, formatSummary, sanitizeError }
