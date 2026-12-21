'use strict'

const MODES = new Set(['native', 'restricted', 'development', 'disposable'])
const BACKENDS = new Set(['docker', 'podman', 'bubblewrap'])
const ALLOWED_SHELLS = new Set(['sh', 'bash'])

const LIMIT_RANGES = Object.freeze({
  cpus: [1, 8, 2],
  memoryMB: [128, 8192, 1024],
  pids: [16, 512, 128],
  storageMB: [16, 2048, 512],
})

const LOCAL_IMAGE_RE = /^(localhost\/)?[a-z0-9][a-z0-9_-]{0,63}(\/[a-z0-9][a-z0-9._-]{0,63})?(:[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?$/
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const LOADER_ENV_RE = /^(LD_|DYLD_|BASH_ENV$|ENV$|CDPATH$|GLOBIGNORE$|PS4$|SHELLOPTS$|BASHOPTS$|IFS$|PROMPT_COMMAND$|PERL5OPT$|PERL5LIB$|PYTHONSTARTUP$|PYTHONPATH$|NODE_OPTIONS$|RUBYOPT$|JAVA_TOOL_OPTIONS$|_JAVA_OPTIONS$|GCONV_PATH$)/i
const CREDENTIAL_ENV_RE = /(?:^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIAL|CREDENTIALS|API_KEY|APIKEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|AUTH|COOKIE|SESSION|BEARER|PAT|SSH_AUTH_SOCK)(?:$|_)|^(AWS|GCP|GOOGLE_APPLICATION_CREDENTIALS|AZURE|DOCKER_CONFIG|KUBECONFIG|OPENAI|ANTHROPIC|GEMINI|PGPASSWORD|MYSQL_PWD)(?:$|_)/i

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function assertKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw Error(`Unknown ${label} field: ${key}`)
  }
}

function validateIntRange(val, min, max, name) {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw Error(`Invalid limit ${name}: expected integer ${min}..${max}`)
  }
  return val
}

function validateLocalImage(image) {
  if (typeof image !== 'string' || !image || image.length > 256) {
    throw Error('Container backend requires a local image reference.')
  }
  if (!LOCAL_IMAGE_RE.test(image) || image.includes('..')) {
    throw Error(`Invalid local image reference: ${image}`)
  }
  return image
}

function normalizeSandbox(input, opts = {}) {
  if (input === undefined) return { mode: 'native' }
  if (!isPlainObject(input)) throw Error('Sandbox policy must be an object.')

  const mode = input.mode
  if (typeof mode !== 'string' || !MODES.has(mode)) {
    throw Error('Sandbox mode must be native, restricted, development, or disposable.')
  }

  if (mode === 'native') {
    assertKeys(input, new Set(['mode']), 'sandbox')
    return { mode: 'native' }
  }

  assertKeys(input, new Set(['mode', 'backend', 'image', 'limits', 'network']), 'sandbox')

  const backend = input.backend
  if (typeof backend !== 'string' || !BACKENDS.has(backend)) {
    throw Error('Non-native sandbox requires backend docker, podman, or bubblewrap.')
  }

  const expectedNetwork = mode === 'development' ? 'development' : 'none'
  if (input.network !== undefined && input.network !== expectedNetwork) {
    throw Error(`Invalid network for ${mode} mode: expected ${expectedNetwork}.`)
  }

  if (backend === 'bubblewrap') {
    const platform = opts.platform || process.platform
    if (platform !== 'linux') throw Error('Bubblewrap sandbox is only supported on Linux.')
    if (mode === 'development') throw Error('Bubblewrap sandbox does not support development mode.')
    if (input.image !== undefined) throw Error('Bubblewrap sandbox forbids image.')

    let storageMB = LIMIT_RANGES.storageMB[2]
    if (input.limits !== undefined) {
      if (!isPlainObject(input.limits)) throw Error('Sandbox limits must be an object.')
      for (const key of Object.keys(input.limits)) {
        if (key !== 'storageMB') {
          throw Error(`Bubblewrap sandbox only supports limits.storageMB (cannot enforce ${key}).`)
        }
      }
      if (input.limits.storageMB !== undefined) {
        storageMB = validateIntRange(input.limits.storageMB, LIMIT_RANGES.storageMB[0], LIMIT_RANGES.storageMB[1], 'storageMB')
      }
    }
    return { mode, backend, network: 'none', limits: { storageMB } }
  }

  const image = validateLocalImage(input.image)
  const limits = {}
  if (input.limits !== undefined) {
    if (!isPlainObject(input.limits)) throw Error('Sandbox limits must be an object.')
    assertKeys(input.limits, new Set(Object.keys(LIMIT_RANGES)), 'limits')
  }
  for (const [k, [min, max, def]] of Object.entries(LIMIT_RANGES)) {
    const raw = input.limits?.[k]
    limits[k] = raw === undefined ? def : validateIntRange(raw, min, max, k)
  }

  return { mode, backend, image, network: expectedNetwork, limits }
}

function validateRelativePath(value, field) {
  if (typeof value !== 'string' || !value || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) {
    throw Error(`Invalid ${field}: expected safe relative path.`)
  }
  if (value === '.') return
  if (value.startsWith('/') || value.includes('\\') || /^[A-Za-z]:/.test(value)) {
    throw Error(`Invalid ${field}: absolute or non-portable path is not allowed.`)
  }
  const parts = value.split('/')
  if (parts.some(seg => seg.length === 0 || seg === '..' || seg.includes(':'))) {
    throw Error(`Invalid ${field}: traversal or invalid path segment is not allowed.`)
  }
}

function validateEnv(env) {
  if (!isPlainObject(env)) throw Error('Invalid env: must be an object.')
  const entries = Object.entries(env)
  if (entries.length > 64) throw Error('Invalid env: too many variables.')
  for (const [key, val] of entries) {
    if (!ENV_NAME_RE.test(key)) throw Error(`Invalid env variable name: ${key}`)
    if (LOADER_ENV_RE.test(key)) throw Error(`Forbidden loader env variable: ${key}`)
    if (CREDENTIAL_ENV_RE.test(key)) throw Error(`Forbidden credential env variable: ${key}`)
    if (typeof val !== 'string' || val.length > 4096 || val.includes('\0')) {
      throw Error(`Invalid env value for ${key}`)
    }
  }
}

function validateInvocation(policy, args = {}, w = {}, opts = {}) {
  const normalized = normalizeSandbox(policy, opts)
  if (normalized.mode === 'native') return { ok: true, policy: normalized }

  if (!isPlainObject(args)) throw Error('Invocation args must be an object.')
  if (!w || w.whole === true) {
    throw Error('Non-native sandbox does not allow whole volume workspaces.')
  }

  if (args.sandbox !== undefined) {
    if (typeof args.sandbox !== 'boolean') {
      throw Error('Invalid sandbox argument: expected boolean.')
    }
    if (args.sandbox === false) {
      throw Error('Agent cannot disable or weaken owner sandbox policy.')
    }
    if (args.sandbox === true && normalized.mode === 'development') {
      throw Error('Development sandbox permits network access and cannot satisfy offline sandbox=true.')
    }
  }

  if (args.shell !== undefined && (typeof args.shell !== 'string' || !ALLOWED_SHELLS.has(args.shell))) {
    throw Error('Non-native sandbox only allows sh or bash shell.')
  }

  if (args.env !== undefined) validateEnv(args.env)

  if (args.command !== undefined) {
    if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 8192 || args.command.includes('\0')) {
      throw Error('Invalid command: empty, too long, or contains NUL byte.')
    }
  }

  if (args.cwd !== undefined) validateRelativePath(args.cwd, 'cwd')
  if (args.path !== undefined) validateRelativePath(args.path, 'path')

  return { ok: true, policy: normalized }
}

module.exports = { normalizeSandbox, validateInvocation }
