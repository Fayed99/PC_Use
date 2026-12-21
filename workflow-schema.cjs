'use strict'
const z = require('zod')

const MAX_WORKFLOW_BYTES = 32 * 1024
const MAX_TEXT_CHARS = 8192

function isSafeRelativePath(value, allowDot = false) {
 if (typeof value !== 'string' || !value || value.length > 4096) return false
 if (allowDot && value === '.') return true
 if (value.startsWith('/') || value.endsWith('/') || /[\\:\x00\r\n]/.test(value)) return false
 const parts = value.split('/')
 for (const part of parts) {
  if (!part || part === '.' || part === '..') return false
 }
 return true
}

const relFilePath = z.string().min(1).max(4096).refine(v => isSafeRelativePath(v, false), 'Use a relative path without traversal')
const relCwdPath = z.string().min(1).max(4096).refine(v => isSafeRelativePath(v, true), 'Use a relative working directory without traversal')
const fileExtension = z.string().regex(/^\.[A-Za-z0-9]{1,16}$/, 'Extension must be a dot followed by 1..16 ASCII alphanumeric characters')
const utcTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be strict 24-hour UTC HH:MM')
const calendarDays = z.array(z.number().int().min(1).max(7)).min(1).max(7).refine(days => new Set(days).size === days.length, 'Calendar days must be unique ISO weekdays 1..7')
const versionHash = z.string().length(64)
const boundedText = z.string().max(MAX_TEXT_CHARS)

const whenSchema = z.strictObject({
 fromStep: z.number().int().min(1).max(15),
 operator: z.enum(['contains', 'equals', 'not_contains', 'not_equals']),
 value: z.string().min(1).max(1024)
})

const triggerSchema = z.discriminatedUnion('kind', [
 z.strictObject({ kind: z.literal('delay'), seconds: z.number().int().min(1).max(86400) }),
 z.strictObject({ kind: z.literal('interval'), seconds: z.number().int().min(60).max(86400) }),
 z.strictObject({
  kind: z.literal('event'),
  event: z.enum(['file_created', 'file_updated', 'file_moved']),
  path: relFilePath.optional(),
  directory: relCwdPath.optional(),
  extension: fileExtension.optional(),
  debounceSeconds: z.number().int().min(1).max(300).optional()
 }),
 z.strictObject({
  kind: z.literal('calendar'),
  days: calendarDays,
  time: utcTime
 }),
 z.strictObject({ kind: z.literal('webhook') })
])

const stepSchema = z.discriminatedUnion('op', [
 z.strictObject({
  op: z.literal('execute_command'),
  command: z.string().trim().min(1).max(4096),
  cwd: relCwdPath.optional(),
  timeoutMs: z.number().int().min(1000).max(120000),
  sandbox: z.boolean().optional()
 }),
 z.strictObject({
  op: z.literal('write'),
  path: relFilePath,
  version: versionHash,
  text: boundedText,
  when: whenSchema.optional()
 }),
 z.strictObject({
  op: z.literal('modify'),
  path: relFilePath,
  version: versionHash,
  find: z.string().min(1).max(MAX_TEXT_CHARS),
  text: boundedText,
  when: whenSchema.optional()
 }),
 z.strictObject({
  op: z.literal('create'),
  path: relFilePath,
  text: z.union([boundedText,z.strictObject({fromStep:z.number().int().min(1).max(15)})]),
  when: whenSchema.optional()
 }),
 z.strictObject({
  op: z.literal('read'),
  path: relFilePath
 }),
 z.strictObject({
  op: z.literal('browser'),
  action: z.enum(['open', 'inspect', 'navigate', 'click', 'fill', 'submit', 'network', 'close']),
  url: z.string().min(1).max(2048).optional(),
  selector: z.string().min(1).max(1024).optional(),
  value: boundedText.optional()
 })
])

const workflowSchema = z.strictObject({
 workspace: z.string().uuid(),
 name: z.string().trim().min(1).max(80),
 trigger: triggerSchema,
 maxRuns: z.number().int().min(1).max(100),
 ttlSeconds: z.number().int().min(60).max(604800),
 retries: z.number().int().min(0).max(3),
 rollback: z.boolean(),
 steps: z.array(stepSchema).min(1).max(16)
})

function requireHttpUrl(raw, stepIndex) {
 if (typeof raw !== 'string' || !raw.trim()) {
  throw new Error(`Step ${stepIndex + 1}: browser action requires an HTTP or HTTPS url.`)
 }
 let parsed
 try {
  parsed = new URL(raw)
 } catch {
  throw new Error(`Step ${stepIndex + 1}: invalid browser url.`)
 }
 if (parsed.username || parsed.password) throw Error('Do not include credentials in workflow URLs.')
 if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
  throw new Error(`Step ${stepIndex + 1}: browser url must use http or https.`)
 }
}

function forbidBrowserFields(step, fields, stepIndex) {
 for (const field of fields) {
  if (step[field] !== undefined) {
   throw new Error(`Step ${stepIndex + 1}: browser action "${step.action}" does not accept "${field}".`)
  }
 }
}

function validateBrowserSteps(steps) {
 let browserOpen = false
 for (let i = 0; i < steps.length; i++) {
  const step = steps[i]
  if (step.op !== 'browser') continue
  switch (step.action) {
   case 'open':
    if (browserOpen) throw new Error(`Step ${i + 1}: browser is already open; close it before opening again.`)
    requireHttpUrl(step.url, i)
    forbidBrowserFields(step, ['selector', 'value'], i)
    browserOpen = true
    break
   case 'navigate':
    if (!browserOpen) throw new Error(`Step ${i + 1}: browser must be opened before "${step.action}".`)
    requireHttpUrl(step.url, i)
    forbidBrowserFields(step, ['selector', 'value'], i)
    break
   case 'click':
   case 'submit':
    if (!browserOpen) throw new Error(`Step ${i + 1}: browser must be opened before "${step.action}".`)
    if (typeof step.selector !== 'string' || !step.selector.trim()) {
     throw new Error(`Step ${i + 1}: browser action "${step.action}" requires a selector.`)
    }
    forbidBrowserFields(step, ['url', 'value'], i)
    break
   case 'fill':
    if (!browserOpen) throw new Error(`Step ${i + 1}: browser must be opened before "fill".`)
    if (typeof step.selector !== 'string' || !step.selector.trim()) {
     throw new Error(`Step ${i + 1}: browser action "fill" requires a selector.`)
    }
    if (typeof step.value !== 'string') {
     throw new Error(`Step ${i + 1}: browser action "fill" requires a value.`)
    }
    forbidBrowserFields(step, ['url'], i)
    break
   case 'inspect':
    if (!browserOpen) throw new Error(`Step ${i + 1}: browser must be opened before "inspect".`)
    if (step.selector !== undefined && !step.selector.trim()) {
     throw new Error(`Step ${i + 1}: browser action "inspect" selector cannot be empty.`)
    }
    forbidBrowserFields(step, ['url', 'value'], i)
    break
   case 'network':
    if (!browserOpen) throw new Error(`Step ${i + 1}: browser must be opened before "network".`)
    forbidBrowserFields(step, ['url', 'selector', 'value'], i)
    break
   case 'close':
    if (!browserOpen) throw new Error(`Step ${i + 1}: browser must be opened before "close".`)
    forbidBrowserFields(step, ['url', 'selector', 'value'], i)
    browserOpen = false
    break
  }
 }
}

function parseWorkflow(args) {
 const parsed = workflowSchema.parse(args)
 if (Buffer.byteLength(JSON.stringify(parsed), 'utf8') > MAX_WORKFLOW_BYTES) {
  throw new Error('Workflow definition exceeds 32 KiB limit.')
 }
 if (
  parsed.trigger.kind === 'event' &&
  parsed.trigger.path !== undefined &&
  (parsed.trigger.directory !== undefined || parsed.trigger.extension !== undefined)
 ) {
  throw new Error('Event trigger cannot combine "path" with "directory" or "extension".')
 }
 validateBrowserSteps(parsed.steps)
 for(const [i,step] of parsed.steps.entries()){
  if(step.when !== undefined){
   const n = step.when.fromStep
   const source = parsed.steps[n - 1]
   if(n > i || !source || source.op !== 'read'){
    throw new Error(`Step ${i + 1}: "when" must reference an earlier read step.`)
   }
  }
  if(step.op!=='create'||typeof step.text==='string')continue
  const n=step.text.fromStep
  const source=parsed.steps[n-1]
  if(n>i||!(['execute_command','read'].includes(source.op)||source.op==='browser'&&source.action==='inspect')){
   throw Error('Use an earlier read, command or browser inspection as the text source.')
  }
 }
 return parsed
}

module.exports = { workflowSchema, parseWorkflow }
