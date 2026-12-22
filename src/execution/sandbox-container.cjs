'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')

const BACKENDS = new Set(['docker', 'podman'])
const MODES = new Set(['restricted', 'disposable', 'development'])
const SHELLS = { sh: '/bin/sh', bash: '/bin/bash' }
const IMAGE_RE = /^[a-z0-9][a-z0-9._/:@-]{0,254}$/
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const REMOTE_HOST_RE = /^(?:ssh|tcp|http|https|tls):\/\//i
const LOCAL_ENDPOINT_RE = /^(?:unix|npipe):\/\//i
const PROBE_TIMEOUT_MS = 5000
const CLEANUP_TIMEOUT_MS = 5000
const MAX_COMMAND_LEN = 8192
const MAX_ENV_VARS = 64
const MAX_ENV_VAL_LEN = 4096

const SAFE_HOST_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SystemRoot',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PATHEXT',
  'XDG_RUNTIME_DIR',
  'DOCKER_CONFIG',
]

const DOCKER_PROXY_VARS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'FTP_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'ftp_proxy',
  'no_proxy',
  'all_proxy',
]

const BOOTSTRAP_SCRIPT = 'cp -R /source/. /work/ && cd /work && exec "$1" -c "$2"'

function defaultRunFile(exe, args, options = {}) {
  return new Promise((resolve, reject) => {
    try {
      execFile(
        exe,
        args,
        {
          timeout: options.timeout ?? PROBE_TIMEOUT_MS,
          maxBuffer: 256 * 1024,
          env: options.env,
          windowsHide: true,
          encoding: 'utf8',
        },
        (err, stdout) => {
          if (err) return reject(err)
          resolve(typeof stdout === 'string' ? stdout : '')
        }
      )
    } catch (err) {
      reject(err)
    }
  })
}

function validateInt(val, name, min, max) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw Error(`Invalid limits.${name}: expected integer in ${min}..${max}.`)
  }
  return val
}

function validateLimits(limits = {}) {
  if (!limits || typeof limits !== 'object') {
    throw Error('Invalid limits object.')
  }
  return {
    cpus: validateInt(limits.cpus ?? 2, 'cpus', 1, 8),
    memoryMB: validateInt(limits.memoryMB ?? 1024, 'memoryMB', 128, 8192),
    pids: validateInt(limits.pids ?? 128, 'pids', 16, 512),
    storageMB: validateInt(limits.storageMB ?? 256, 'storageMB', 16, 2048),
  }
}

function validateEnv(env) {
  if (env === undefined || env === null) return []
  if (typeof env !== 'object' || Array.isArray(env)) {
    throw Error('Invalid env: expected plain object.')
  }
  const entries = Object.entries(env)
  if (entries.length > MAX_ENV_VARS) {
    throw Error(`Invalid env: maximum ${MAX_ENV_VARS} variables allowed.`)
  }
  const out = []
  for (const [k, v] of entries) {
    if (!ENV_KEY_RE.test(k)) throw Error(`Invalid env variable name: ${k}`)
    if (typeof v !== 'string' || v.length > MAX_ENV_VAL_LEN || v.includes('\x00')) {
      throw Error(`Invalid env variable value for: ${k}`)
    }
    out.push([k, v])
  }
  return out
}

function buildSpawnEnv(hostEnv) {
  const src = hostEnv || process.env
  const clean = {}
  for (const k of SAFE_HOST_ENV_KEYS) {
    if (typeof src[k] === 'string') clean[k] = src[k]
  }
  return clean
}

function assertLocalHostEnv(hostEnv) {
  const src = hostEnv || process.env
  for (const key of ['DOCKER_HOST', 'CONTAINER_HOST']) {
    const val = typeof src[key] === 'string' ? src[key].trim() : ''
    if (val && (REMOTE_HOST_RE.test(val) || !LOCAL_ENDPOINT_RE.test(val))) {
      throw Error(`Remote container host (${key}) is not allowed.`)
    }
  }
  const podConn = typeof src.CONTAINER_CONNECTION === 'string' ? src.CONTAINER_CONNECTION.trim() : ''
  if (podConn && !/^(?:podman-machine-default(?:-root)?|local)$/i.test(podConn)) {
    throw Error('Remote Podman connection override (CONTAINER_CONNECTION) is not allowed.')
  }
}

function assertNoImageVolumes(inspectJson, image) {
  let parsed
  try {
    parsed = JSON.parse(inspectJson)
  } catch {
    throw Error(`Could not inspect local image "${image}".`)
  }
  const entry = Array.isArray(parsed) ? parsed[0] : parsed
  const volumes = entry && entry.Config && entry.Config.Volumes
  if (volumes && typeof volumes === 'object' && Object.keys(volumes).length > 0) {
    throw Error(`Local image "${image}" declares VOLUME mounts, which are disallowed in sandbox mode.`)
  }
}

function podmanMountsConfPaths(hostEnv, options = {}) {
  if (Array.isArray(options.podmanMountsConfPaths)) {
    return options.podmanMountsConfPaths
  }
  const src = hostEnv || process.env
  const paths = ['/usr/share/containers/mounts.conf', '/etc/containers/mounts.conf']
  const xdg = typeof src.XDG_CONFIG_HOME === 'string' && src.XDG_CONFIG_HOME.trim()
    ? src.XDG_CONFIG_HOME.trim()
    : (typeof src.HOME === 'string' && src.HOME.trim() ? path.join(src.HOME.trim(), '.config') : '')
  if (xdg) paths.push(path.join(xdg, 'containers', 'mounts.conf'))
  return paths
}

async function assertNoPodmanAutoMounts(hostEnv, options = {}) {
  const readFile = options.readFile || (p => fs.promises.readFile(p, 'utf8'))
  for (const filePath of podmanMountsConfPaths(hostEnv, options)) {
    let text
    try {
      text = await readFile(filePath)
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) continue
      throw Error(`Could not inspect Podman mounts.conf (${filePath}); refusing to run sandbox.`)
    }
    if (typeof text !== 'string') {
      throw Error(`Could not inspect Podman mounts.conf (${filePath}); refusing to run sandbox.`)
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line && !line.startsWith('#')) {
        throw Error('Podman mounts.conf configures automatic mounts, which are disallowed in sandbox mode.')
      }
    }
  }
}

async function probeRuntime(backend, exe, image, runFile, spawnEnv, hostEnv, options = {}) {
  const run = async args => {
    try {
      return (await runFile(exe, args, { timeout: PROBE_TIMEOUT_MS, env: spawnEnv })).trim()
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw Error(`Container runtime "${backend}" is not installed or unavailable.`)
      }
      throw err
    }
  }

  if (backend === 'docker') {
    let endpoint = ''
    try {
      endpoint = await run(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
    } catch (err) {
      if (/not installed/i.test(err.message)) throw err
      throw Error('Could not verify local Docker context.')
    }
    if (endpoint && !LOCAL_ENDPOINT_RE.test(endpoint)) {
      throw Error('Remote Docker contexts are not allowed.')
    }
    let osType = ''
    try {
      osType = (await run(['info', '--format', '{{.OSType}}'])).toLowerCase()
    } catch {
      throw Error('Local Docker runtime is unavailable.')
    }
    if (osType !== 'linux') {
      throw Error('Local Linux container runtime is required.')
    }
  } else {
    let infoLine = ''
    try {
      infoLine = await run(['info', '--format', '{{.Host.OS}}|{{.Host.ServiceIsRemote}}'])
    } catch (err) {
      if (/not installed/i.test(err.message)) throw err
      throw Error('Local Podman runtime is unavailable.')
    }
    const [osRaw = '', remoteRaw = ''] = infoLine.split('|').map(s => s.trim())
    if (osRaw.toLowerCase() !== 'linux') {
      throw Error('Local Linux container runtime is required.')
    }
    if (remoteRaw.toLowerCase() !== 'false') {
      throw Error('Remote or indeterminate Podman runtimes (ServiceIsRemote != false) are not allowed.')
    }
    await assertNoPodmanAutoMounts(hostEnv, options)
  }

  let inspectJson = ''
  try {
    inspectJson = await run(['image', 'inspect', '--', image])
  } catch (err) {
    if (/not installed/i.test(err.message)) throw err
    throw Error(`Local image "${image}" is not present (image pulls are disabled).`)
  }
  assertNoImageVolumes(inspectJson, image)
}

async function containerSpec(params = {}, options = {}) {
  if (!params || typeof params !== 'object') {
    throw Error('Provide container parameters.')
  }
  const { backend, image, mode, source, command, shell = 'sh', env, limits } = params

  if (typeof backend !== 'string' || !BACKENDS.has(backend)) {
    throw Error('Invalid backend: expected "docker" or "podman".')
  }
  if (typeof image !== 'string' || !IMAGE_RE.test(image) || image.includes('..')) {
    throw Error('Invalid local image reference.')
  }
  if (typeof mode !== 'string' || !MODES.has(mode)) {
    throw Error('Invalid mode: expected "restricted", "disposable", or "development".')
  }
  if (
    typeof source !== 'string' ||
    !source ||
    !(path.isAbsolute(source) || path.win32.isAbsolute(source)) ||
    /[,\x00-\x1f\x7f]/.test(source)
  ) {
    throw Error('Invalid source path: expected clean absolute directory path.')
  }
  const checkDir = options.isDirectory || (p => {
    try { return fs.statSync(p).isDirectory() } catch { return false }
  })
  if (!checkDir(source)) {
    throw Error('Source directory does not exist.')
  }
  if (typeof command !== 'string' || !command.trim() || command.length > MAX_COMMAND_LEN || command.includes('\x00')) {
    throw Error(`Invalid command: expected non-empty string up to ${MAX_COMMAND_LEN} characters.`)
  }
  if (typeof shell !== 'string' || !Object.hasOwn(SHELLS, shell)) {
    throw Error('Invalid shell: expected "sh" or "bash".')
  }

  const validLimits = validateLimits(limits)
  const validEnv = validateEnv(env)
  const hostEnv = options.hostEnv || process.env
  assertLocalHostEnv(hostEnv)
  const spawnEnv = buildSpawnEnv(hostEnv)

  const exe = options.exe || backend
  const runFile = options.runFile || defaultRunFile
  await probeRuntime(backend, exe, image, runFile, spawnEnv, hostEnv, options)

  const containerName = `pcuse-sbx-${crypto.randomBytes(12).toString('hex')}`
  const network = mode === 'development' ? 'bridge' : 'none'

  const args = [
    'run',
    '--rm',
    '-i',
    '--name', containerName,
    '--pull=never',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--user', '65532:65532',
    `--network=${network}`,
    `--cpus=${validLimits.cpus}`,
    `--memory=${validLimits.memoryMB}m`,
    `--memory-swap=${validLimits.memoryMB}m`,
    `--pids-limit=${validLimits.pids}`,
    '--mount', `type=bind,src=${source},dst=/source,readonly`,
    '--tmpfs', `/work:rw,exec,nosuid,nodev,size=${validLimits.storageMB}m,uid=65532,gid=65532,mode=0700`,
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=64m,mode=1777',
    '--workdir', '/work',
  ]

  if (backend === 'podman') {
    args.push('--no-hosts', '--unsetenv-all', '--http-proxy=false')
  }

  args.push(
    '-e', 'HOME=/work',
    '-e', 'TMPDIR=/tmp',
    '-e', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  )
  const userEnvKeys = new Set(validEnv.map(([k]) => k))
  if (backend === 'docker') {
    for (const proxyVar of DOCKER_PROXY_VARS) {
      if (!userEnvKeys.has(proxyVar)) {
        args.push('-e', `${proxyVar}=`)
      }
    }
  }
  for (const [k, v] of validEnv) {
    args.push('-e', `${k}=${v}`)
  }

  args.push(
    '--entrypoint', '/bin/sh',
    image,
    '-c',
    BOOTSTRAP_SCRIPT,
    'pc-use-bootstrap',
    SHELLS[shell],
    command,
  )

  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    try {
      await runFile(exe, ['rm', '-f', '--', containerName], {
        timeout: CLEANUP_TIMEOUT_MS,
        env: spawnEnv,
      })
    } catch {
      // Container may already have exited and been removed via --rm.
    }
  }

  return { exe, args, env: spawnEnv, cleanup }
}

module.exports = { containerSpec }
