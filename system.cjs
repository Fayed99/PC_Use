'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')

const CMD_TIMEOUT_MS = 2500
const CMD_MAX_BUFFER = 256 * 1024
const CPU_SAMPLE_MS = 100
const CPU_MIN_DELTA_MS = 50
const GPU_CACHE_TTL_MS = 60_000
const MAX_POWER_SUPPLIES = 32
const MAX_GPUS = 16

let lastCpu = null
let gpuCache = null

function execText(file, args, options = {}) {
  return new Promise(resolve => {
    try {
      execFile(
        file,
        args,
        {
          timeout: options.timeout ?? CMD_TIMEOUT_MS,
          maxBuffer: options.maxBuffer ?? CMD_MAX_BUFFER,
          windowsHide: true,
          encoding: 'utf8',
        },
        (err, stdout) => {
          if (err || typeof stdout !== 'string') return resolve(null)
          resolve(stdout)
        }
      )
    } catch {
      resolve(null)
    }
  })
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}

function round1(n) {
  return Math.round(n * 10) / 10
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function sumCpuTimes(cpus) {
  if (!Array.isArray(cpus) || cpus.length === 0) return null
  let idle = 0
  let total = 0
  for (const cpu of cpus) {
    const t = cpu && cpu.times
    if (!t) continue
    const coreIdle = Number(t.idle) || 0
    const coreTotal =
      (Number(t.user) || 0) +
      (Number(t.nice) || 0) +
      (Number(t.sys) || 0) +
      coreIdle +
      (Number(t.irq) || 0)
    idle += coreIdle
    total += coreTotal
  }
  if (!Number.isFinite(total) || total <= 0) return null
  return { idle, total }
}

function computeCpuPercent(prev, curr) {
  if (!prev || !curr) return null
  const totalDelta = curr.total - prev.total
  const idleDelta = curr.idle - prev.idle
  if (!Number.isFinite(totalDelta) || totalDelta <= 0) return null
  if (!Number.isFinite(idleDelta)) return null
  const used = totalDelta - idleDelta
  return round1(clamp((used / totalDelta) * 100, 0, 100))
}

async function readCpuPercent(deps = {}) {
  const getCpus = deps.cpus || os.cpus
  const now = deps.now || Date.now
  const sleep = deps.sleep || delay
  const sampleMs = deps.sampleMs ?? CPU_SAMPLE_MS
  const useCache = deps.useCache !== false

  try {
    const first = sumCpuTimes(getCpus())
    if (!first) return null
    const t0 = now()

    if (useCache && lastCpu && t0 - lastCpu.at >= CPU_MIN_DELTA_MS) {
      const pct = computeCpuPercent(lastCpu.sample, first)
      if (pct !== null) {
        lastCpu = { sample: first, at: t0 }
        return pct
      }
    }

    await sleep(sampleMs)
    const second = sumCpuTimes(getCpus())
    const t1 = now()
    if (!second) return null
    if (useCache) lastCpu = { sample: second, at: t1 }
    return computeCpuPercent(first, second)
  } catch {
    return null
  }
}

function parseLinuxMeminfo(text) {
  if (typeof text !== 'string' || !text) return null
  let totalKb = null
  let availKb = null
  for (const line of text.split(/\r?\n/)) {
    if (totalKb === null && line.startsWith('MemTotal:')) {
      const m = line.match(/MemTotal:\s*(\d+)\s*kB/i)
      if (m) totalKb = Number(m[1])
    } else if (availKb === null && line.startsWith('MemAvailable:')) {
      const m = line.match(/MemAvailable:\s*(\d+)\s*kB/i)
      if (m) availKb = Number(m[1])
    }
    if (totalKb !== null && availKb !== null) break
  }
  if (!Number.isFinite(totalKb) || totalKb <= 0) return null
  if (!Number.isFinite(availKb) || availKb < 0) return null
  const ramTotal = totalKb * 1024
  const ramAvail = availKb * 1024
  const ramUsed = Math.max(0, Math.min(ramTotal, ramTotal - ramAvail))
  return { ramUsed, ramTotal }
}

async function readRam(deps = {}) {
  const platform = deps.platform || process.platform
  const readFile = deps.readFile || (p => fs.promises.readFile(p, 'utf8'))
  const totalmem = deps.totalmem || os.totalmem
  const freemem = deps.freemem || os.freemem

  if (platform === 'linux') {
    try {
      const text = await readFile('/proc/meminfo')
      const parsed = parseLinuxMeminfo(text)
      if (parsed) return parsed
    } catch {
      // Fall back to Node os builtins below.
    }
  }

  try {
    const total = Number(totalmem())
    const free = Number(freemem())
    if (!Number.isFinite(total) || total <= 0) {
      return { ramUsed: null, ramTotal: null }
    }
    const ramTotal = Math.round(total)
    const ramUsed =
      Number.isFinite(free) && free >= 0
        ? Math.max(0, Math.min(ramTotal, Math.round(total - free)))
        : null
    return { ramUsed, ramTotal }
  } catch {
    return { ramUsed: null, ramTotal: null }
  }
}

function defaultDiskTarget(platform = process.platform, homedir = os.homedir) {
  if (platform === 'win32') {
    try {
      const home = homedir()
      const root = home ? path.win32.parse(home).root : ''
      if (root) return root
    } catch {
      // Fallback below.
    }
    return process.env.SystemDrive ? `${process.env.SystemDrive}\\` : 'C:\\'
  }
  return '/'
}

async function readDisk(deps = {}) {
  const platform = deps.platform || process.platform
  const statfs = deps.statfs || fs.promises.statfs
  const target = deps.diskPath || defaultDiskTarget(platform, deps.homedir || os.homedir)

  if (typeof statfs !== 'function') {
    return { diskFree: null, diskTotal: null }
  }

  try {
    const s = await statfs(target)
    if (!s) return { diskFree: null, diskTotal: null }
    const bsize = Number(s.bsize)
    const blocks = Number(s.blocks)
    const avail = Number(s.bavail ?? s.bfree)
    if (!Number.isFinite(bsize) || bsize <= 0 || !Number.isFinite(blocks) || blocks <= 0) {
      return { diskFree: null, diskTotal: null }
    }
    const diskTotal = Math.round(blocks * bsize)
    const diskFree =
      Number.isFinite(avail) && avail >= 0
        ? Math.max(0, Math.min(diskTotal, Math.round(avail * bsize)))
        : null
    return { diskFree, diskTotal }
  } catch {
    return { diskFree: null, diskTotal: null }
  }
}

function parseMacBattery(output) {
  if (typeof output !== 'string' || !output) return null
  const values = []
  for (const line of output.split(/\r?\n/)) {
    if (!/battery/i.test(line)) continue
    const m = line.match(/(\d{1,3})%/)
    if (!m) continue
    const pct = Number(m[1])
    if (Number.isFinite(pct) && pct >= 0 && pct <= 100) values.push(pct)
  }
  if (values.length === 0) return null
  const avg = values.reduce((a, b) => a + b, 0) / values.length
  return Math.round(clamp(avg, 0, 100))
}

function parseWindowsBattery(output) {
  if (typeof output !== 'string' || !output.trim()) return null
  const m = output.trim().match(/-?\d+(?:\.\d+)?/)
  if (!m) return null
  const n = Number(m[0])
  if (!Number.isFinite(n) || n < 0 || n > 100) return null
  return Math.round(clamp(n, 0, 100))
}

async function readLinuxBattery(deps = {}) {
  const readdir = deps.readdir || fs.promises.readdir
  const readFile = deps.readFile || (p => fs.promises.readFile(p, 'utf8'))
  const baseDir = deps.powerSupplyDir || '/sys/class/power_supply'

  let entries
  try {
    entries = await readdir(baseDir)
  } catch {
    return null
  }
  if (!Array.isArray(entries) || entries.length === 0) return null

  let weightedSum = 0
  let totalWeight = 0
  let simpleSum = 0
  let simpleCount = 0

  for (const name of entries.slice(0, MAX_POWER_SUPPLIES)) {
    const dir = path.join(baseDir, name)
    let type
    try {
      type = (await readFile(path.join(dir, 'type'))).trim()
    } catch {
      continue
    }
    if (type !== 'Battery') continue

    let capRaw
    try {
      capRaw = (await readFile(path.join(dir, 'capacity'))).trim()
    } catch {
      continue
    }
    const cap = Number(capRaw)
    if (!Number.isFinite(cap) || cap < 0 || cap > 100) continue

    simpleSum += cap
    simpleCount += 1

    let weight = 0
    for (const file of ['energy_full', 'charge_full']) {
      try {
        const w = Number((await readFile(path.join(dir, file))).trim())
        if (Number.isFinite(w) && w > 0) {
          weight = w
          break
        }
      } catch {
        // Optional weighting file.
      }
    }
    if (weight > 0) {
      weightedSum += cap * weight
      totalWeight += weight
    }
  }

  if (simpleCount === 0) return null
  const avg = totalWeight > 0 ? weightedSum / totalWeight : simpleSum / simpleCount
  return Math.round(clamp(avg, 0, 100))
}

async function readBatteryPercent(deps = {}) {
  const platform = deps.platform || process.platform
  const run = deps.execText || execText

  if (platform === 'linux') {
    return readLinuxBattery(deps)
  }
  if (platform === 'darwin') {
    const out = await run('/usr/bin/pmset', ['-g', 'batt'])
    return parseMacBattery(out)
  }
  if (platform === 'win32') {
    const out = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Measure-Object -Property EstimatedChargeRemaining -Average).Average',
    ])
    return parseWindowsBattery(out)
  }
  return null
}

function normalizeGpus(list) {
  if (!Array.isArray(list)) return null
  const seen = new Set()
  const out = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const cleaned = raw.replace(/\s*\(rev\s+[0-9a-f]+\)\s*$/i, '').replace(/\s+/g, ' ').trim()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    out.push(cleaned)
    if (out.length >= MAX_GPUS) break
  }
  return out.length > 0 ? out : null
}

function parseLspciGpus(output) {
  if (typeof output !== 'string' || !output) return null
  const list = []
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/\b(?:VGA compatible controller|3D controller|Display controller)\b[^:]*:\s*(.+)$/i)
    if (m && m[1]) list.push(m[1])
  }
  return normalizeGpus(list)
}

function parseLineListGpus(output) {
  if (typeof output !== 'string' || !output) return null
  return normalizeGpus(output.split(/\r?\n/))
}

function parseMacGpus(output) {
  if (typeof output !== 'string' || !output.trim()) return null
  try {
    const data = JSON.parse(output)
    const items = Array.isArray(data && data.SPDisplaysDataType) ? data.SPDisplaysDataType : []
    const names = items.map(item => (item && (item.sppci_model || item._name)) || '')
    return normalizeGpus(names)
  } catch {
    return null
  }
}

async function readGpus(deps = {}) {
  const platform = deps.platform || process.platform
  const run = deps.execText || execText
  const now = deps.now || Date.now
  const useCache = deps.useCache !== false

  if (useCache && gpuCache && now() - gpuCache.at < GPU_CACHE_TTL_MS) {
    return gpuCache.value ? [...gpuCache.value] : null
  }

  let result = null
  if (platform === 'linux') {
    const lspciOut = await run('lspci', [])
    result = parseLspciGpus(lspciOut)
    if (!result) {
      const nvOut = await run('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'])
      result = parseLineListGpus(nvOut)
    }
  } else if (platform === 'darwin') {
    const out = await run('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], {
      timeout: 3000,
      maxBuffer: 512 * 1024,
    })
    result = parseMacGpus(out)
  } else if (platform === 'win32') {
    const out = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance -ClassName Win32_VideoController -ErrorAction SilentlyContinue).Name',
    ])
    result = parseLineListGpus(out)
  }

  if (useCache) {
    gpuCache = { value: result ? [...result] : null, at: now() }
  }
  return result
}

function readPlatform(deps = {}) {
  try {
    const p = (deps.osPlatform || os.platform)()
    return typeof p === 'string' && p ? p : null
  } catch {
    return null
  }
}

function readHostname(deps = {}) {
  try {
    const h = (deps.hostname || os.hostname)()
    return typeof h === 'string' && h.trim() ? h.trim() : null
  } catch {
    return null
  }
}

function readUptime(deps = {}) {
  try {
    const u = Number((deps.uptime || os.uptime)())
    return Number.isFinite(u) && u >= 0 ? Math.floor(u) : null
  } catch {
    return null
  }
}

async function snapshot(deps) {
  const opts = deps && typeof deps === 'object' ? deps : undefined
  const [cpuPercent, ram, disk, batteryPercent, gpus] = await Promise.all([
    readCpuPercent(opts),
    readRam(opts),
    readDisk(opts),
    readBatteryPercent(opts),
    readGpus(opts),
  ])

  return {
    cpuPercent,
    ramUsed: ram.ramUsed,
    ramTotal: ram.ramTotal,
    diskFree: disk.diskFree,
    diskTotal: disk.diskTotal,
    platform: readPlatform(opts),
    hostname: readHostname(opts),
    uptime: readUptime(opts),
    batteryPercent,
    gpus,
  }
}

function resetCaches() {
  lastCpu = null
  gpuCache = null
}

module.exports = {
  snapshot,
  _internal: {
    sumCpuTimes,
    computeCpuPercent,
    readCpuPercent,
    parseLinuxMeminfo,
    readRam,
    defaultDiskTarget,
    readDisk,
    parseMacBattery,
    parseWindowsBattery,
    readLinuxBattery,
    readBatteryPercent,
    normalizeGpus,
    parseLspciGpus,
    parseLineListGpus,
    parseMacGpus,
    readGpus,
    resetCaches,
  },
}
