'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { containerSpec } = require('../src/execution/sandbox-container.cjs')

function makeMockRuntime({
  osType = 'linux',
  contextHost = 'unix:///var/run/docker.sock',
  podmanRemote = 'false',
  hasImage = true,
  imageVolumes = null,
  missingExe = false,
} = {}) {
  const calls = []
  const runFile = async (exe, args) => {
    calls.push({ exe, args })
    if (missingExe) throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
    if (args[0] === 'context') return contextHost + '\n'
    if (args[0] === 'info') {
      if (exe === 'podman') return `${osType}|${podmanRemote}\n`
      return osType + '\n'
    }
    if (args[0] === 'image' && args[1] === 'inspect') {
      if (!hasImage) throw Error('No such image')
      return JSON.stringify([{ Id: 'sha256:abc', Config: { Volumes: imageVolumes } }])
    }
    if (args[0] === 'rm') return ''
    return ''
  }
  return { calls, runFile }
}

function makeMockReadFile(files = {}) {
  return async p => {
    if (Object.prototype.hasOwnProperty.call(files, p)) {
      const v = files[p]
      if (v instanceof Error) throw v
      return v
    }
    throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
  }
}

test('validates backend, image, mode, source, command, shell, env, and limits strictly', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-sbx-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { runFile } = makeMockRuntime()
  const base = {
    backend: 'docker',
    image: 'alpine:3.20',
    mode: 'restricted',
    source: dir,
    command: 'echo hi',
    shell: 'sh',
    limits: { cpus: 2, memoryMB: 512, pids: 64, storageMB: 128 },
  }
  const opts = { runFile, hostEnv: { PATH: '/usr/bin' } }

  await a.rejects(containerSpec({ ...base, backend: 'lxc' }, opts), /backend/i)
  await a.rejects(containerSpec({ ...base, image: '-bad-image' }, opts), /image/i)
  await a.rejects(containerSpec({ ...base, image: 'alpine latest' }, opts), /image/i)
  await a.rejects(containerSpec({ ...base, mode: 'host' }, opts), /mode/i)
  await a.rejects(containerSpec({ ...base, source: 'relative/path' }, opts), /source/i)
  await a.rejects(containerSpec({ ...base, source: '/tmp/has,comma' }, opts), /source/i)
  await a.rejects(containerSpec({ ...base, command: '' }, opts), /command/i)
  await a.rejects(containerSpec({ ...base, shell: 'zsh' }, opts), /shell/i)
  await a.rejects(containerSpec({ ...base, env: { 'BAD-KEY': '1' } }, opts), /env/i)
  await a.rejects(containerSpec({ ...base, limits: { ...base.limits, cpus: 0 } }, opts), /cpus/i)
  await a.rejects(containerSpec({ ...base, limits: { ...base.limits, cpus: 9 } }, opts), /cpus/i)
  await a.rejects(containerSpec({ ...base, limits: { ...base.limits, memoryMB: 64 } }, opts), /memoryMB/i)
  await a.rejects(containerSpec({ ...base, limits: { ...base.limits, pids: 1000 } }, opts), /pids/i)
  await a.rejects(containerSpec({ ...base, limits: { ...base.limits, storageMB: 4096 } }, opts), /storageMB/i)
})

test('builds hardened docker spec with positional bootstrap, read-only /source, tmpfs /work, no host secrets, and targeted cleanup', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-sbx-doc-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { calls, runFile } = makeMockRuntime()

  const spec = await containerSpec(
    {
      backend: 'docker',
      image: 'node:22-alpine',
      mode: 'disposable',
      source: dir,
      command: 'echo "$FOO"; ls /work',
      shell: 'bash',
      env: { FOO: 'bar' },
      limits: { cpus: 2, memoryMB: 1024, pids: 128, storageMB: 256 },
    },
    {
      runFile,
      hostEnv: {
        PATH: '/usr/bin:/bin',
        HOME: '/home/alice',
        AWS_SECRET_ACCESS_KEY: 'super-secret',
        OPENAI_API_KEY: 'sk-secret',
      },
    }
  )

  a.equal(spec.exe, 'docker')
  a.ok(spec.args.includes('--rm'))
  a.ok(spec.args.includes('-i'))
  a.ok(spec.args.includes('--pull=never'))
  a.ok(spec.args.includes('--read-only'))
  a.ok(spec.args.includes('--cap-drop=ALL'))
  a.ok(spec.args.includes('--security-opt=no-new-privileges:true'))
  a.ok(spec.args.includes('--network=none'))
  a.ok(spec.args.includes('--cpus=2'))
  a.ok(spec.args.includes('--memory=1024m'))
  a.ok(spec.args.includes('--pids-limit=128'))
  a.ok(spec.args.includes('65532:65532'))
  a.ok(spec.args.some(x => x === `type=bind,src=${dir},dst=/source,readonly`))
  a.ok(spec.args.some(x => x.startsWith('/work:rw,exec,nosuid,nodev,') && x.includes('size=256m') && x.includes('uid=65532')))
  a.ok(spec.args.includes('FOO=bar'))
  // All 10 upper/lowercase Docker proxy env vars explicitly cleared unless user-supplied
  for (const pv of ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'ftp_proxy', 'no_proxy', 'all_proxy']) {
    a.ok(spec.args.includes(`${pv}=`), `expected ${pv}= to be explicitly cleared`)
  }

  // Positional bootstrap arguments at end (no command interpolation, cp -R without preserving owner)
  const tail = spec.args.slice(-5)
  a.equal(tail[0], '-c')
  a.match(tail[1], /cp -R \/source\/\. \/work\/ && cd \/work && exec "\$1" -c "\$2"/)
  a.equal(tail[2], 'pc-use-bootstrap')
  a.equal(tail[3], '/bin/bash')
  a.equal(tail[4], 'echo "$FOO"; ls /work')

  // Host secrets stripped from spawn env
  a.equal(spec.env.AWS_SECRET_ACCESS_KEY, undefined)
  a.equal(spec.env.OPENAI_API_KEY, undefined)
  a.equal(spec.env.PATH, '/usr/bin:/bin')

  // Cleanup forcibly removes ONLY that unique container name
  const nameIdx = spec.args.indexOf('--name')
  const cname = spec.args[nameIdx + 1]
  a.match(cname, /^pcuse-sbx-[0-9a-f]{24}$/)

  await spec.cleanup()
  const rmCall = calls.find(c => c.args[0] === 'rm')
  a.deepEqual(rmCall, { exe: 'docker', args: ['rm', '-f', '--', cname] })
})

test('builds podman spec with development bridge network and disables podman auto-mounts', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-sbx-pod-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { runFile } = makeMockRuntime()

  const spec = await containerSpec(
    {
      backend: 'podman',
      image: 'localhost/dev:latest',
      mode: 'development',
      source: dir,
      command: 'id',
      shell: 'sh',
      limits: { cpus: 1, memoryMB: 256, pids: 32, storageMB: 64 },
    },
    { runFile, hostEnv: { PATH: '/usr/bin', HOME: '/home/alice' }, readFile: makeMockReadFile({ '/etc/containers/mounts.conf': '# comment only\n\n' }) }
  )

  a.equal(spec.exe, 'podman')
  a.ok(spec.args.includes('--network=bridge'))
  a.ok(spec.args.includes('--no-hosts'))
  a.ok(spec.args.includes('--unsetenv-all'))
  a.ok(spec.args.includes('--http-proxy=false'))
  a.equal(spec.args[spec.args.length - 2], '/bin/sh')
})

test('Docker preserves explicitly supplied proxy env while clearing unset proxy vars', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-sbx-px-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const spec = await containerSpec(
    {
      backend: 'docker',
      image: 'alpine:3.20',
      mode: 'development',
      source: dir,
      command: 'env',
      shell: 'sh',
      env: { HTTP_PROXY: 'http://127.0.0.1:8080' },
      limits: { cpus: 1, memoryMB: 256, pids: 32, storageMB: 64 },
    },
    { runFile: makeMockRuntime().runFile, hostEnv: {} }
  )
  a.ok(spec.args.includes('HTTP_PROXY=http://127.0.0.1:8080'))
  a.ok(!spec.args.includes('HTTP_PROXY='))
  a.ok(spec.args.includes('http_proxy='))
  a.ok(spec.args.includes('HTTPS_PROXY='))
})

test('fails closed on remote contexts, non-linux runtimes, missing local images, or missing runtime executable', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-sbx-fail-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const base = {
    backend: 'docker',
    image: 'alpine:3.20',
    mode: 'restricted',
    source: dir,
    command: 'echo hi',
    shell: 'sh',
    limits: { cpus: 1, memoryMB: 256, pids: 32, storageMB: 64 },
  }

  // Remote DOCKER_HOST env
  await a.rejects(
    containerSpec(base, {
      runFile: makeMockRuntime().runFile,
      hostEnv: { DOCKER_HOST: 'ssh://remote.example.com' },
    }),
    /remote/i
  )

  // Remote docker context endpoint
  await a.rejects(
    containerSpec(base, {
      runFile: makeMockRuntime({ contextHost: 'tcp://10.0.0.5:2376' }).runFile,
      hostEnv: {},
    }),
    /remote/i
  )

  // Non-Linux container engine (e.g. Windows containers)
  await a.rejects(
    containerSpec(base, {
      runFile: makeMockRuntime({ osType: 'windows' }).runFile,
      hostEnv: {},
    }),
    /linux/i
  )

  // Missing local image (no pull allowed)
  await a.rejects(
    containerSpec(base, {
      runFile: makeMockRuntime({ hasImage: false }).runFile,
      hostEnv: {},
    }),
    /local image/i
  )

  // Image declaring VOLUME mounts is rejected
  await a.rejects(
    containerSpec(base, {
      runFile: makeMockRuntime({ imageVolumes: { '/data': {} } }).runFile,
      hostEnv: {},
    }),
    /VOLUME/i
  )

  // Remote Podman runtime (ServiceIsRemote=true) is rejected independent of socket
  await a.rejects(
    containerSpec({ ...base, backend: 'podman' }, {
      runFile: makeMockRuntime({ podmanRemote: 'true' }).runFile,
      hostEnv: {},
      readFile: makeMockReadFile(),
    }),
    /remote|indeterminate/i
  )

  // Indeterminate Podman ServiceIsRemote is rejected
  await a.rejects(
    containerSpec({ ...base, backend: 'podman' }, {
      runFile: makeMockRuntime({ podmanRemote: '<no value>' }).runFile,
      hostEnv: {},
      readFile: makeMockReadFile(),
    }),
    /remote|indeterminate/i
  )

  // Podman configured auto-mount in system or owner mounts.conf is rejected
  await a.rejects(
    containerSpec({ ...base, backend: 'podman' }, {
      runFile: makeMockRuntime().runFile,
      hostEnv: { HOME: '/home/alice' },
      readFile: makeMockReadFile({ '/etc/containers/mounts.conf': '/etc/secrets:/run/secrets\n' }),
    }),
    /mounts\.conf/i
  )
  await a.rejects(
    containerSpec({ ...base, backend: 'podman' }, {
      runFile: makeMockRuntime().runFile,
      hostEnv: { HOME: dir },
      readFile: makeMockReadFile({ [path.join(dir, '.config', 'containers', 'mounts.conf')]: '/host/a:/ctr/a\n' }),
    }),
    /mounts\.conf/i
  )

  // Unreadable mounts.conf fails closed
  await a.rejects(
    containerSpec({ ...base, backend: 'podman' }, {
      runFile: makeMockRuntime().runFile,
      hostEnv: { HOME: '/home/alice' },
      readFile: makeMockReadFile({ '/usr/share/containers/mounts.conf': Object.assign(Error('EACCES'), { code: 'EACCES' }) }),
    }),
    /mounts\.conf/i
  )

  // Missing runtime executable
  await a.rejects(
    containerSpec(base, {
      runFile: makeMockRuntime({ missingExe: true }).runFile,
      hostEnv: {},
    }),
    /not installed|unavailable/i
  )
})
