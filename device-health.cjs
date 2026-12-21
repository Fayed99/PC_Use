'use strict'

const os = require('node:os')
const { z } = require('zod')

const IDENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const PERMISSIONS = ['health', 'browse', 'read', 'read_binary', 'upload_binary']

function isAbsoluteRoot(value) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/.test(value)) return false
  if (value.startsWith('/') && !value.startsWith('//')) return true
  if (/^[A-Za-z]:[\\/]/.test(value)) return true
  return false
}

function isSafeRelativeCwd(value) {
  if (typeof value !== 'string' || !value || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) return false
  if (value === '.') return true
  if (value.startsWith('/') || value.includes('\\') || /^[A-Za-z]:/.test(value)) return false
  const parts = value.split('/')
  return parts.every(seg => seg.length > 0 && seg !== '.' && seg !== '..' && !seg.includes(':'))
}

const jobSchema = z
  .object({
    name: z.string().regex(IDENT_RE, 'Job name must be 1..64 ASCII characters starting with alphanumeric.'),
    command: z
      .string()
      .min(1)
      .max(4096)
      .refine(s => s.trim().length > 0, { message: 'Command must be non-empty.' }),
    cwd: z.string().refine(isSafeRelativeCwd, { message: 'cwd must be "." or a safe relative portable path.' }),
    timeoutMs: z.number().int().min(1000).max(120000),
    sandbox: z.boolean(),
  })
  .strict()

const policySchema = z
  .object({
    id: z.string().regex(IDENT_RE, 'Policy id must be 1..64 ASCII characters starting with alphanumeric.'),
    root: z.string().refine(isAbsoluteRoot, { message: 'root must be an absolute path.' }),
    permissions: z
      .array(z.enum(PERMISSIONS))
      .refine(arr => new Set(arr).size === arr.length, { message: 'Permissions must be unique.' }),
    jobs: z
      .array(jobSchema)
      .max(16)
      .refine(arr => new Set(arr.map(j => j.name)).size === arr.length, { message: 'Job names must be unique.' }),
  })
  .strict()

function health(osMod = os) {
  const platform = String(osMod.platform())
  const cpuList = typeof osMod.cpus === 'function' ? osMod.cpus() : []
  const cpus =
    Array.isArray(cpuList) && cpuList.length > 0
      ? cpuList.length
      : typeof osMod.availableParallelism === 'function'
        ? osMod.availableParallelism()
        : 0
  let load1 = null
  if (platform !== 'win32' && typeof osMod.loadavg === 'function') {
    const avg = osMod.loadavg()
    load1 = Array.isArray(avg) && Number.isFinite(avg[0]) ? avg[0] : null
  }
  return {
    platform,
    arch: String(osMod.arch()),
    cpus,
    freeMemory: Number(osMod.freemem()),
    totalMemory: Number(osMod.totalmem()),
    uptime: Math.floor(Number(osMod.uptime())),
    load1,
  }
}

function parsePolicy(raw) {
  const parsed = policySchema.parse(raw)
  return {
    id: parsed.id,
    root: parsed.root,
    permissions: parsed.permissions,
    jobs: parsed.jobs,
  }
}

module.exports = { health, parsePolicy }
