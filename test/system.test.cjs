'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { snapshot, _internal } = require('../src/desktop/system.cjs')

const EXPECTED_KEYS = [
  'batteryPercent',
  'cpuPercent',
  'diskFree',
  'diskTotal',
  'gpus',
  'hostname',
  'platform',
  'ramTotal',
  'ramUsed',
  'uptime',
]

test('live snapshot returns exact schema with valid types, units, and ranges', async () => {
  _internal.resetCaches()
  const s1 = await snapshot()

  a.deepEqual(Object.keys(s1).sort(), EXPECTED_KEYS)

  a.equal(typeof s1.platform, 'string')
  a.equal(s1.platform, os.platform())

  a.equal(typeof s1.hostname, 'string')
  a.ok(s1.hostname.length > 0)

  a.equal(typeof s1.uptime, 'number')
  a.ok(Number.isInteger(s1.uptime) && s1.uptime >= 0)

  a.ok(s1.cpuPercent === null || (typeof s1.cpuPercent === 'number' && s1.cpuPercent >= 0 && s1.cpuPercent <= 100))

  a.equal(typeof s1.ramTotal, 'number')
  a.equal(typeof s1.ramUsed, 'number')
  a.ok(s1.ramTotal > 0)
  a.ok(s1.ramUsed >= 0 && s1.ramUsed <= s1.ramTotal)

  a.ok(s1.diskTotal === null || (typeof s1.diskTotal === 'number' && s1.diskTotal > 0))
  a.ok(s1.diskFree === null || (typeof s1.diskFree === 'number' && s1.diskFree >= 0))
  if (s1.diskTotal !== null && s1.diskFree !== null) {
    a.ok(s1.diskFree <= s1.diskTotal)
  }

  a.ok(
    s1.batteryPercent === null ||
      (typeof s1.batteryPercent === 'number' && s1.batteryPercent >= 0 && s1.batteryPercent <= 100)
  )

  a.ok(
    s1.gpus === null ||
      (Array.isArray(s1.gpus) && s1.gpus.length > 0 && s1.gpus.every(g => typeof g === 'string' && g.length > 0))
  )

  // Second snapshot should also succeed cleanly.
  const s2 = await snapshot()
  a.deepEqual(Object.keys(s2).sort(), EXPECTED_KEYS)
  a.ok(s2.cpuPercent === null || (typeof s2.cpuPercent === 'number' && s2.cpuPercent >= 0 && s2.cpuPercent <= 100))
})

test('CPU percentage math and sampling handle deltas, bounds, and errors', async () => {
  const mk = (user, idle) => [{ times: { user, nice: 0, sys: 0, idle, irq: 0 } }]
  const t1 = _internal.sumCpuTimes(mk(100, 900))
  const t2 = _internal.sumCpuTimes(mk(125, 975))
  a.equal(_internal.computeCpuPercent(t1, t2), 25)
  a.equal(_internal.computeCpuPercent(t1, t1), null)
  a.equal(_internal.computeCpuPercent(null, t2), null)
  a.equal(_internal.sumCpuTimes([]), null)

  let step = 0
  const samples = [mk(100, 100), mk(160, 140)]
  const pct = await _internal.readCpuPercent({
    cpus: () => samples[step++],
    sleep: async () => {},
    useCache: false,
  })
  a.equal(pct, 60)

  const errPct = await _internal.readCpuPercent({
    cpus: () => {
      throw Error('unavailable')
    },
    useCache: false,
  })
  a.equal(errPct, null)
})

test('RAM reader parses Linux /proc/meminfo and falls back to os builtins', async () => {
  const meminfo = [
    'MemTotal:       16000000 kB',
    'MemFree:         1000000 kB',
    'MemAvailable:    6000000 kB',
  ].join('\n')

  const linuxRam = await _internal.readRam({
    platform: 'linux',
    readFile: async () => meminfo,
    totalmem: () => 1,
    freemem: () => 0,
  })
  a.deepEqual(linuxRam, {
    ramTotal: 16000000 * 1024,
    ramUsed: 10000000 * 1024,
  })

  const fallbackRam = await _internal.readRam({
    platform: 'linux',
    readFile: async () => {
      throw Error('ENOENT')
    },
    totalmem: () => 8 * 1024 ** 3,
    freemem: () => 3 * 1024 ** 3,
  })
  a.deepEqual(fallbackRam, {
    ramTotal: 8 * 1024 ** 3,
    ramUsed: 5 * 1024 ** 3,
  })

  const macRam = await _internal.readRam({
    platform: 'darwin',
    totalmem: () => 16 * 1024 ** 3,
    freemem: () => 4 * 1024 ** 3,
  })
  a.deepEqual(macRam, {
    ramTotal: 16 * 1024 ** 3,
    ramUsed: 12 * 1024 ** 3,
  })

  const brokenRam = await _internal.readRam({
    platform: 'win32',
    totalmem: () => {
      throw Error('fail')
    },
  })
  a.deepEqual(brokenRam, { ramUsed: null, ramTotal: null })
})

test('disk reader computes bytes from statfs and resolves platform roots', async () => {
  a.equal(_internal.defaultDiskTarget('linux'), '/')
  a.equal(_internal.defaultDiskTarget('darwin'), '/')
  a.equal(_internal.defaultDiskTarget('win32', () => 'D:\\Users\\alice'), 'D:\\')

  const okDisk = await _internal.readDisk({
    platform: 'linux',
    statfs: async target => {
      a.equal(target, '/')
      return { bsize: 4096, blocks: 1000, bavail: 400, bfree: 450 }
    },
  })
  a.deepEqual(okDisk, {
    diskTotal: 4096 * 1000,
    diskFree: 4096 * 400,
  })

  const errDisk = await _internal.readDisk({
    platform: 'linux',
    statfs: async () => {
      throw Error('EACCES')
    },
  })
  a.deepEqual(errDisk, { diskFree: null, diskTotal: null })
})

test('battery reader handles Linux sysfs, macOS pmset, Windows PowerShell, and desktops', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-bat-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  // Desktop: AC only -> null
  fs.mkdirSync(path.join(dir, 'AC'))
  fs.writeFileSync(path.join(dir, 'AC', 'type'), 'Mains\n')
  a.equal(await _internal.readLinuxBattery({ powerSupplyDir: dir }), null)

  // Two batteries with different capacities -> weighted average
  fs.mkdirSync(path.join(dir, 'BAT0'))
  fs.writeFileSync(path.join(dir, 'BAT0', 'type'), 'Battery\n')
  fs.writeFileSync(path.join(dir, 'BAT0', 'capacity'), '80\n')
  fs.writeFileSync(path.join(dir, 'BAT0', 'energy_full'), '30000000\n')

  fs.mkdirSync(path.join(dir, 'BAT1'))
  fs.writeFileSync(path.join(dir, 'BAT1', 'type'), 'Battery\n')
  fs.writeFileSync(path.join(dir, 'BAT1', 'capacity'), '40\n')
  fs.writeFileSync(path.join(dir, 'BAT1', 'energy_full'), '10000000\n')

  a.equal(await _internal.readLinuxBattery({ powerSupplyDir: dir }), 70)

  // macOS pmset
  const macOut = [
    "Now drawing from 'Battery Power'",
    ' -InternalBattery-0 (id=1234567)\t84%; discharging; 4:12 remaining present: true',
  ].join('\n')
  a.equal(
    await _internal.readBatteryPercent({
      platform: 'darwin',
      execText: async () => macOut,
    }),
    84
  )
  a.equal(
    await _internal.readBatteryPercent({
      platform: 'darwin',
      execText: async () => "Now drawing from 'AC Power'\n",
    }),
    null
  )

  // Windows PowerShell
  a.equal(
    await _internal.readBatteryPercent({
      platform: 'win32',
      execText: async () => '63.6\r\n',
    }),
    64
  )
  a.equal(
    await _internal.readBatteryPercent({
      platform: 'win32',
      execText: async () => '\r\n',
    }),
    null
  )
})

test('GPU reader parses Linux, macOS, and Windows outputs and returns null when unavailable', async () => {
  const lspciOut = [
    '00:02.0 VGA compatible controller: Intel Corporation Alder Lake-P Integrated Graphics Controller (rev 0c)',
    '01:00.0 3D controller: NVIDIA Corporation GA107M [GeForce RTX 3050 Mobile] (rev a1)',
    '02:00.0 Network controller: Intel Corporation Wi-Fi 6E AX211',
  ].join('\n')

  a.deepEqual(
    await _internal.readGpus({
      platform: 'linux',
      useCache: false,
      execText: async cmd => (cmd === 'lspci' ? lspciOut : null),
    }),
    [
      'Intel Corporation Alder Lake-P Integrated Graphics Controller',
      'NVIDIA Corporation GA107M [GeForce RTX 3050 Mobile]',
    ]
  )

  // Fallback to nvidia-smi if lspci fails
  a.deepEqual(
    await _internal.readGpus({
      platform: 'linux',
      useCache: false,
      execText: async cmd => (cmd === 'nvidia-smi' ? 'NVIDIA GeForce RTX 4090\nNVIDIA GeForce RTX 4090\n' : null),
    }),
    ['NVIDIA GeForce RTX 4090']
  )

  // macOS system_profiler JSON
  const macJson = JSON.stringify({
    SPDisplaysDataType: [
      { _name: 'applegpu', sppci_model: 'Apple M3 Max' },
      { _name: 'External Display GPU' },
    ],
  })
  a.deepEqual(
    await _internal.readGpus({
      platform: 'darwin',
      useCache: false,
      execText: async () => macJson,
    }),
    ['Apple M3 Max', 'External Display GPU']
  )
  a.equal(_internal.parseMacGpus('not-json'), null)

  // Windows PowerShell
  a.deepEqual(
    await _internal.readGpus({
      platform: 'win32',
      useCache: false,
      execText: async () => 'AMD Radeon RX 7900 XTX\r\nMicrosoft Basic Display Adapter\r\n',
    }),
    ['AMD Radeon RX 7900 XTX', 'Microsoft Basic Display Adapter']
  )

  // Unavailable -> null (not [])
  a.equal(
    await _internal.readGpus({
      platform: 'linux',
      useCache: false,
      execText: async () => null,
    }),
    null
  )
})

test('snapshot never throws and returns nulls when all probes fail', async () => {
  const failing = {
    platform: 'linux',
    useCache: false,
    cpus: () => {
      throw Error('no cpu')
    },
    readFile: async () => {
      throw Error('no file')
    },
    readdir: async () => {
      throw Error('no dir')
    },
    totalmem: () => {
      throw Error('no mem')
    },
    freemem: () => {
      throw Error('no mem')
    },
    statfs: async () => {
      throw Error('no disk')
    },
    execText: async () => null,
    osPlatform: () => {
      throw Error('no platform')
    },
    hostname: () => {
      throw Error('no host')
    },
    uptime: () => {
      throw Error('no uptime')
    },
  }

  const res = await snapshot(failing)
  a.deepEqual(res, {
    cpuPercent: null,
    ramUsed: null,
    ramTotal: null,
    diskFree: null,
    diskTotal: null,
    platform: null,
    hostname: null,
    uptime: null,
    batteryPercent: null,
    gpus: null,
  })
})
