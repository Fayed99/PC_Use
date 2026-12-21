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

function sameIdentity(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs
  )
}

function readWithFs(filePath, fsMod = fs) {
  validatePath(filePath)

  let beforePath
  try {
    beforePath = fsMod.lstatSync(filePath)
  } catch {
    throw Error('Integration file is unavailable.')
  }

  if (beforePath.isSymbolicLink() || !beforePath.isFile()) {
    throw Error('Integration file must be a local regular file.')
  }
  if (beforePath.size > MAX_BYTES) {
    throw Error('Integration file exceeds maximum size (256 KiB).')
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
    throw Error('Integration file could not be opened safely.')
  }

  try {
    let beforeFd
    try {
      beforeFd = fsMod.fstatSync(fd)
    } catch {
      throw Error('Integration file is unavailable.')
    }

    if (!beforeFd.isFile()) {
      throw Error('Integration file must be a local regular file.')
    }
    if (!sameIdentity(beforePath, beforeFd)) {
      throw Error('Integration file changed during read.')
    }
    if (beforeFd.size > MAX_BYTES) {
      throw Error('Integration file exceeds maximum size (256 KiB).')
    }

    const buf = Buffer.allocUnsafe(MAX_BYTES + 1)
    let total = 0
    while (total <= MAX_BYTES) {
      let n
      try {
        n = fsMod.readSync(fd, buf, total, buf.length - total, null)
      } catch {
        throw Error('Integration file could not be read.')
      }
      if (n <= 0) break
      total += n
      if (total > MAX_BYTES) {
        throw Error('Integration file exceeds maximum size (256 KiB).')
      }
    }

    let afterFd
    let afterPath
    try {
      afterFd = fsMod.fstatSync(fd)
      afterPath = fsMod.lstatSync(filePath)
    } catch {
      throw Error('Integration file changed during read.')
    }

    if (
      total !== beforeFd.size ||
      !afterFd.isFile() ||
      afterPath.isSymbolicLink() ||
      !afterPath.isFile() ||
      !sameIdentity(beforeFd, afterFd) ||
      !sameIdentity(beforeFd, afterPath)
    ) {
      throw Error('Integration file changed during read.')
    }

    const slice = buf.subarray(0, total)
    if (slice.includes(0)) {
      throw Error('Integration file must be valid UTF-8 text.')
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(slice)
    } catch {
      throw Error('Integration file must be valid UTF-8 text.')
    }
  } finally {
    try {
      fsMod.closeSync(fd)
    } catch {}
  }
}

function readIntegrationFile(filePath) {
  return readWithFs(filePath, fs)
}

module.exports = {
  readIntegrationFile,
  _internal: { readWithFs, MAX_BYTES },
}
