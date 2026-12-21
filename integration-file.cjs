'use strict'

const fs = require('node:fs')
const path = require('node:path')

const MAX_BYTES = 256 * 1024
const MAX_PATH_LEN = 4096
const CONTROL_RE = /[\x00-\x1f\x7f]/
const REMOTE_OR_DEVICE_RE = /^(?:\\\\|\/\/)/

function validatePath(filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.length > MAX_PATH_LEN) {
    throw Error('Invalid integration file path.')
  }
  if (CONTROL_RE.test(filePath)) {
    throw Error('Invalid integration file path.')
  }
  if (REMOTE_OR_DEVICE_RE.test(filePath)) {
    throw Error('Remote or device paths are not allowed.')
  }
  const ext = path.extname(filePath).toLowerCase()
  if (ext !== '.json') {
    throw Error('Integration file must be a local .json file.')
  }
}

function validateSkillPath(filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.length > MAX_PATH_LEN) {
    throw Error('Invalid skill file path.')
  }
  if (CONTROL_RE.test(filePath)) {
    throw Error('Invalid skill file path.')
  }
  if (REMOTE_OR_DEVICE_RE.test(filePath)) {
    throw Error('Remote or device paths are not allowed.')
  }
  const isWinAbs = process.platform === 'win32'
    ? /^[A-Za-z]:[\\/]/.test(filePath)
    : path.isAbsolute(filePath)
  if (!isWinAbs) {
    throw Error('Skill file must be an absolute local path.')
  }
  if (path.basename(filePath) !== 'SKILL.md') {
    throw Error('Skill file must be named SKILL.md.')
  }
}

function sameIdentity(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs
  )
}

function readBoundedUtf8(filePath, validate, label, fsMod = fs) {
  validate(filePath)

  let beforePath
  try {
    beforePath = fsMod.lstatSync(filePath)
  } catch {
    throw Error(`${label} is unavailable.`)
  }

  if (beforePath.isSymbolicLink() || !beforePath.isFile()) {
    throw Error(`${label} must be a local regular file.`)
  }
  if (beforePath.size > MAX_BYTES) {
    throw Error(`${label} exceeds maximum size (256 KiB).`)
  }

  const c = fsMod.constants || {}
  const flags =
    (c.O_RDONLY || 0) |
    (c.O_NOFOLLOW || 0) |
    (c.O_NONBLOCK || 0)

  let fd
  try {
    fd = fsMod.openSync(filePath, flags)
  } catch {
    throw Error(`${label} could not be opened safely.`)
  }

  try {
    let beforeFd
    try {
      beforeFd = fsMod.fstatSync(fd)
    } catch {
      throw Error(`${label} is unavailable.`)
    }

    if (!beforeFd.isFile()) {
      throw Error(`${label} must be a local regular file.`)
    }
    if (!sameIdentity(beforePath, beforeFd)) {
      throw Error(`${label} changed during read.`)
    }
    if (beforeFd.size > MAX_BYTES) {
      throw Error(`${label} exceeds maximum size (256 KiB).`)
    }

    const buf = Buffer.allocUnsafe(MAX_BYTES + 1)
    let total = 0
    while (total <= MAX_BYTES) {
      let n
      try {
        n = fsMod.readSync(fd, buf, total, buf.length - total, null)
      } catch {
        throw Error(`${label} could not be read.`)
      }
      if (n <= 0) break
      total += n
      if (total > MAX_BYTES) {
        throw Error(`${label} exceeds maximum size (256 KiB).`)
      }
    }

    let afterFd
    let afterPath
    try {
      afterFd = fsMod.fstatSync(fd)
      afterPath = fsMod.lstatSync(filePath)
    } catch {
      throw Error(`${label} changed during read.`)
    }

    if (
      total !== beforeFd.size ||
      !afterFd.isFile() ||
      afterPath.isSymbolicLink() ||
      !afterPath.isFile() ||
      !sameIdentity(beforeFd, afterFd) ||
      !sameIdentity(beforeFd, afterPath)
    ) {
      throw Error(`${label} changed during read.`)
    }

    const slice = buf.subarray(0, total)
    if (slice.includes(0)) {
      throw Error(`${label} must be valid UTF-8 text.`)
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(slice)
    } catch {
      throw Error(`${label} must be valid UTF-8 text.`)
    }
  } finally {
    try {
      fsMod.closeSync(fd)
    } catch {}
  }
}

function readWithFs(filePath, fsMod = fs) {
  return readBoundedUtf8(filePath, validatePath, 'Integration file', fsMod)
}

function readSkillWithFs(filePath, fsMod = fs) {
  return readBoundedUtf8(filePath, validateSkillPath, 'Skill file', fsMod)
}

function readIntegrationFile(filePath) {
  return readWithFs(filePath, fs)
}

function readSkillFile(filePath) {
  return readSkillWithFs(filePath, fs)
}

module.exports = {
  readIntegrationFile,
  readSkillFile,
  _internal: { readWithFs, readSkillWithFs, MAX_BYTES },
}
