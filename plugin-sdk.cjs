'use strict'

const { z } = require('zod')

const MAX_MANIFEST_BYTES = 32 * 1024
const MAX_TOOLS = 16
const MAX_PATH_LEN = 512
const MAX_QUERY_LEN = 256
const MAX_OFFSET = 100_000
const MAX_BYTES_FILTER = 1024 * 1024 * 1024

const IDENT_RE = /^[a-z][a-z0-9_]{0,31}$/
const VERSION_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const EXT_RE = /^\.?[a-zA-Z0-9]{1,16}$/
const CONTROL_RE = /[\x00-\x1f\x7f]/
const MARKUP_RE = /[<>]/
const POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function assertNoPollution(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') return
  if (seen.has(value)) throw Error('Cyclic plugin structure is not allowed.')
  seen.add(value)

  if (Array.isArray(value)) {
    for (const item of value) assertNoPollution(item, seen)
    return
  }

  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    throw Error('Forbidden non-plain object in plugin payload.')
  }

  for (const key of Object.keys(value)) {
    if (POLLUTION_KEYS.has(key)) {
      throw Error(`Forbidden prototype pollution key: ${key}`)
    }
    assertNoPollution(value[key], seen)
  }
}

function isSafeRelativePath(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > MAX_PATH_LEN) return false
  if (CONTROL_RE.test(p)) return false
  if (p.includes('\\') || p.includes(':')) return false
  if (p === '.') return true
  if (p.startsWith('/') || p.endsWith('/')) return false
  const parts = p.split('/')
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') return false
  }
  return true
}

function displayString(label, maxLen) {
  return z
    .string({ error: `${label} must be a string.` })
    .refine(s => !CONTROL_RE.test(s), `${label} must not contain control characters.`)
    .refine(s => !MARKUP_RE.test(s), `${label} must not contain markup characters.`)
    .transform(s => s.trim())
    .refine(s => s.length >= 1 && s.length <= maxLen, `${label} must be 1..${maxLen} characters.`)
}

const identSchema = label =>
  z
    .string({ error: `${label} must be a string.` })
    .regex(IDENT_RE, `${label} must start with a lowercase letter and use [a-z0-9_] up to 32 chars.`)

const safePathSchema = z
  .string({ error: 'path must be a string.' })
  .refine(isSafeRelativePath, 'Invalid path: must be "." or a safe portable relative path without traversal.')

const querySchema = z
  .string({ error: 'query must be a string.' })
  .min(1, 'query must not be empty.')
  .max(MAX_QUERY_LEN, `query must be at most ${MAX_QUERY_LEN} characters.`)
  .refine(s => !CONTROL_RE.test(s), 'query must not contain control characters.')

const offsetSchema = z.number().int().min(0).max(MAX_OFFSET)
const byteFilterSchema = z.number().int().min(0).max(MAX_BYTES_FILTER)

const baseToolFields = {
  name: identSchema('tool name'),
  description: displayString('tool description', 200),
}

const pathOnlyArgs = z.strictObject({ path: safePathSchema })

const findFilesArgs = z
  .strictObject({
    path: safePathSchema,
    extension: z.string().regex(EXT_RE, 'Invalid file extension.').optional(),
    minBytes: byteFilterSchema.optional(),
    maxBytes: byteFilterSchema.optional(),
    query: querySchema.optional(),
  })
  .refine(
    a => a.minBytes === undefined || a.maxBytes === undefined || a.minBytes <= a.maxBytes,
    'minBytes must be less than or equal to maxBytes.'
  )

const toolSchema = z.discriminatedUnion('op', [
  z.strictObject({
    ...baseToolFields,
    op: z.literal('browse'),
    args: z.strictObject({ path: safePathSchema, offset: offsetSchema.optional() }),
  }),
  z.strictObject({ ...baseToolFields, op: z.literal('read'), args: pathOnlyArgs }),
  z.strictObject({ ...baseToolFields, op: z.literal('metadata'), args: pathOnlyArgs }),
  z.strictObject({ ...baseToolFields, op: z.literal('duplicates'), args: pathOnlyArgs }),
  z.strictObject({ ...baseToolFields, op: z.literal('snapshot'), args: pathOnlyArgs }),
  z.strictObject({
    ...baseToolFields,
    op: z.literal('search'),
    args: z.strictObject({
      path: safePathSchema,
      query: querySchema,
      content: z.boolean().optional(),
      offset: offsetSchema.optional(),
    }),
  }),
  z.strictObject({ ...baseToolFields, op: z.literal('find_files'), args: findFilesArgs }),
  z.strictObject({
    ...baseToolFields,
    op: z.literal('semantic_search'),
    args: z.strictObject({ path: safePathSchema, query: querySchema }),
  }),
])

const pluginSchema = z
  .strictObject({
    id: identSchema('plugin id'),
    name: displayString('plugin name', 80),
    version: z.string({ error: 'version must be a string.' }).regex(VERSION_RE, 'version must be plain x.y.z.'),
    description: displayString('plugin description', 240),
    tools: z.array(toolSchema).min(1, 'At least one tool is required.').max(MAX_TOOLS, `At most ${MAX_TOOLS} tools allowed.`),
  })
  .refine(
    p => new Set(p.tools.map(t => t.name)).size === p.tools.length,
    'Tool names must be unique within a plugin.'
  )

const runtimeQueryInputSchema = z.strictObject({ query: querySchema })
const runtimeEmptyInputSchema = z.strictObject({})

function formatZodError(err) {
  const issues = err && Array.isArray(err.issues) ? err.issues : []
  if (issues.length === 0) return 'Invalid plugin manifest.'
  return issues.map(i => (i.path && i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ')
}

function deepFreezePlugin(plugin) {
  const frozenTools = plugin.tools.map(t =>
    Object.freeze({
      name: t.name,
      description: t.description,
      op: t.op,
      args: Object.freeze({ ...t.args }),
    })
  )
  return Object.freeze({
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    description: plugin.description,
    tools: Object.freeze(frozenTools),
  })
}

function definePlugin(raw) {
  assertNoPollution(raw)
  const parsed = pluginSchema.safeParse(raw)
  if (!parsed.success) {
    throw Error(formatZodError(parsed.error))
  }
  const serialized = JSON.stringify(parsed.data)
  if (Buffer.byteLength(serialized, 'utf8') > MAX_MANIFEST_BYTES) {
    throw Error('Plugin manifest exceeds maximum size (32 KiB).')
  }
  return deepFreezePlugin(parsed.data)
}

function parsePluginJSON(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw Error('Plugin JSON must be a non-empty string.')
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) {
    throw Error('Plugin JSON exceeds maximum size (32 KiB).')
  }
  let raw
  try {
    raw = JSON.parse(text, (key, value) => {
      if (POLLUTION_KEYS.has(key)) {
        throw Error(`Forbidden prototype pollution key: ${key}`)
      }
      return value
    })
  } catch (err) {
    if (err && /prototype pollution/i.test(err.message)) throw err
    throw Error('Invalid plugin JSON.')
  }
  return definePlugin(raw)
}

function resolveTool(plugin, toolName, input = {}) {
  const validPlugin = definePlugin(plugin)
  if (typeof toolName !== 'string' || !IDENT_RE.test(toolName)) {
    throw Error('Unknown tool name.')
  }
  const tool = validPlugin.tools.find(t => t.name === toolName)
  if (!tool) {
    throw Error(`Tool not found: ${toolName}`)
  }

  assertNoPollution(input)
  const needsQuery =
    (tool.op === 'search' || tool.op === 'find_files' || tool.op === 'semantic_search') &&
    tool.args.query === '$query'

  const resolvedArgs = { ...tool.args }
  if (needsQuery) {
    const parsedInput = runtimeQueryInputSchema.safeParse(input)
    if (!parsedInput.success) {
      throw Error(`Invalid tool input: ${formatZodError(parsedInput.error)}`)
    }
    resolvedArgs.query = parsedInput.data.query
  } else {
    const parsedInput = runtimeEmptyInputSchema.safeParse(input)
    if (!parsedInput.success) {
      throw Error('Invalid tool input: expected empty object {}.')
    }
  }

  return Object.freeze({
    op: tool.op,
    args: Object.freeze(resolvedArgs),
  })
}

module.exports = { definePlugin, resolveTool, parsePluginJSON }
