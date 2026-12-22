'use strict'
const z = require('zod')

const IDENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function isAbsoluteFilePath(value) {
 if (typeof value !== 'string' || !value || value.length > 4096 || /[\x00\r\n]/.test(value)) return false
 if (value.endsWith('/') || value.endsWith('\\')) return false
 if (value.startsWith('/')) return value.length > 1
 if (/^[A-Za-z]:[\\/]/.test(value)) return value.length > 3
 return false
}

function isSafeRelativeSlashPath(value) {
 if (typeof value !== 'string' || !value || value.length > 4096) return false
 if (value.startsWith('/') || value.endsWith('/') || /[\\:\x00\r\n]/.test(value)) return false
 for (const part of value.split('/')) {
  if (!part || part === '.' || part === '..') return false
 }
 return true
}

const ident = z.string().regex(IDENT_RE, 'Identifier must be 1..64 ASCII chars starting with alphanumeric and using only . _ -')
const absConfigPath = z.string().min(1).max(4096).refine(isAbsoluteFilePath, 'Config must be an absolute SSH config file path')
const relSlashPath = z.string().min(1).max(4096).refine(isSafeRelativeSlashPath, 'Path must be a safe relative slash path without traversal')

const deviceSchema = z.strictObject({
 id: ident,
 alias: ident
})

const transferRuleSchema = z.strictObject({
 from: ident,
 to: ident
})

const taskSchema = z.discriminatedUnion('kind', [
 z.strictObject({
  kind: z.literal('job'),
  device: ident,
  job: ident
 }),
 z.strictObject({
  kind: z.literal('transfer'),
  from: ident,
  to: ident,
  path: relSlashPath,
  destination: relSlashPath
 })
])

const workflowSchema = z.strictObject({
 name: ident,
 stages: z.array(z.array(taskSchema).min(1).max(4)).min(1).max(16)
})

const registrySchema = z.strictObject({
 config: absConfigPath,
 devices: z.array(deviceSchema).max(32),
 transfers: z.array(transferRuleSchema),
 workflows: z.array(workflowSchema).max(32)
})

function parseRegistry(raw) {
 const parsed = registrySchema.parse(raw)

 const deviceIds = new Set()
 const aliases = new Set()
 for (const dev of parsed.devices) {
  if (deviceIds.has(dev.id)) throw new Error(`Duplicate device id "${dev.id}".`)
  if (aliases.has(dev.alias)) throw new Error(`Duplicate device alias "${dev.alias}".`)
  deviceIds.add(dev.id)
  aliases.add(dev.alias)
 }

 const approvedTransfers = new Set()
 for (const tr of parsed.transfers) {
  if (!deviceIds.has(tr.from)) throw new Error(`Unknown transfer source device "${tr.from}".`)
  if (!deviceIds.has(tr.to)) throw new Error(`Unknown transfer target device "${tr.to}".`)
  if (tr.from === tr.to) throw new Error(`Self transfer is not allowed for device "${tr.from}".`)
  const pair = `${tr.from}->${tr.to}`
  if (approvedTransfers.has(pair)) throw new Error(`Duplicate transfer rule "${pair}".`)
  approvedTransfers.add(pair)
 }

 const workflowNames = new Set()
 for (const wf of parsed.workflows) {
  if (workflowNames.has(wf.name)) throw new Error(`Duplicate workflow name "${wf.name}".`)
  workflowNames.add(wf.name)

  let taskCount = 0
  for (const stage of wf.stages) {
   taskCount += stage.length
   if (taskCount > 32) throw new Error(`Workflow "${wf.name}" exceeds 32 tasks limit.`)
   for (const task of stage) {
    if (task.kind === 'job') {
     if (!deviceIds.has(task.device)) throw new Error(`Workflow "${wf.name}" references unknown device "${task.device}".`)
    } else {
     if (!deviceIds.has(task.from)) throw new Error(`Workflow "${wf.name}" references unknown device "${task.from}".`)
     if (!deviceIds.has(task.to)) throw new Error(`Workflow "${wf.name}" references unknown device "${task.to}".`)
     if (task.from === task.to) throw new Error(`Workflow "${wf.name}" cannot transfer from "${task.from}" to itself.`)
     if (!approvedTransfers.has(`${task.from}->${task.to}`)) {
      throw new Error(`Workflow "${wf.name}" transfer "${task.from}->${task.to}" is not in approved transfers.`)
     }
    }
   }
  }
 }

 return parsed
}

async function runPlan(plan, execute, signal) {
 if (!plan || !Array.isArray(plan.stages)) throw new Error('Invalid plan.')
 if (typeof execute !== 'function') throw new Error('Execute callback is required.')

 const stages = []
 if (signal?.aborted) return { state: 'cancelled', stages }

 for (const stage of plan.stages) {
  if (signal?.aborted) return { state: 'cancelled', stages }
  const results = await Promise.all(stage.map(async task => {
   try {
    await execute(task, signal)
    return { success: true }
   } catch {
    return { success: false }
   }
  }))
  stages.push(results)
  if (signal?.aborted) return { state: 'cancelled', stages }
  if (results.some(r => !r.success)) return { state: 'failed', stages }
 }

 return { state: 'complete', stages }
}

module.exports = { parseRegistry, runPlan }
