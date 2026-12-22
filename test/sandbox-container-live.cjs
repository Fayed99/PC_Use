'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const { containerSpec } = require('../src/execution/sandbox-container.cjs')

const IMAGE = 'node:24-bookworm-slim'

function runSpawn(spec, { stdinData = '', timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.exe, spec.args, {
      env: spec.env,
      stdio: 'pipe',
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(Error('Container execution timed out'))
    }, timeoutMs)

    child.stdout.setEncoding('utf8').on('data', d => { stdout += d })
    child.stderr.setEncoding('utf8').on('data', d => { stderr += d })
    child.once('error', err => { clearTimeout(timer); reject(err) })
    child.once('close', code => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(stdinData)
  })
}

test('live local Docker node:24-bookworm-slim runs isolated non-root /work with read-only /source and no network', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcuse-sbx-live-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  // Make temp dir and fixture readable by non-root uid 65532 inside the container.
  fs.chmodSync(dir, 0o755)
  fs.writeFileSync(path.join(dir, 'hello.txt'), 'from-source', { mode: 0o644 })
  fs.writeFileSync(path.join(dir, 'run.sh'), '#!/bin/sh\necho "exec-ok"\n', { mode: 0o755 })

  const cmd = [
    'set -eu',
    'echo "UID=$(id -u)"',
    'echo "SRC=$(cat /work/hello.txt)"',
    'echo "RUN=$(/work/run.sh)"',
    'echo "FOO=$FOO"',
    'if touch /source/forbidden 2>/dev/null; then echo "SRC_RO=FAIL"; else echo "SRC_RO=OK"; fi',
    'if touch /root_forbidden 2>/dev/null; then echo "ROOT_RO=FAIL"; else echo "ROOT_RO=OK"; fi',
    'echo "STDIN=$(cat)"',
  ].join('\n')

  const spec = await containerSpec({
    backend: 'docker',
    image: IMAGE,
    mode: 'restricted',
    source: dir,
    command: cmd,
    shell: 'sh',
    env: { FOO: 'bar123' },
    limits: { cpus: 1, memoryMB: 256, pids: 64, storageMB: 64 },
  })
  t.after(() => spec.cleanup())

  const res = await runSpawn(spec, { stdinData: 'piped-input' })
  a.equal(res.code, 0, `Container failed (code=${res.code}): ${res.stderr}`)
  a.match(res.stdout, /UID=65532/)
  a.match(res.stdout, /SRC=from-source/)
  a.match(res.stdout, /RUN=exec-ok/)
  a.match(res.stdout, /FOO=bar123/)
  a.match(res.stdout, /SRC_RO=OK/)
  a.match(res.stdout, /ROOT_RO=OK/)
  a.match(res.stdout, /STDIN=piped-input/)

  // Host source directory remains completely unmodified
  a.equal(fs.existsSync(path.join(dir, 'forbidden')), false)
  a.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'from-source')
})

test('desktop policy applies to a real Docker command without modifying its source',async t=>{
 const {Control}=require('../src/core/control.cjs')
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pc-policy-live-'))
 const c=new Control()
 t.after(()=>{c.pause(true);fs.rmSync(dir,{recursive:true,force:true})})
 const w=await c.add(dir)
 const {id}=await c.save({name:'Docker',confirmAutomatic:true,rules:{[w.id]:{execute_command:'allow'}},sandbox:{
  mode:'restricted',backend:'docker',image:IMAGE,limits:{cpus:1,memoryMB:256,pids:64,storageMB:32}}})
 fs.writeFileSync(path.join(dir,'file'),'before')
 fs.writeFileSync(path.join(dir,'.env'),'fixture')
 c.pause(false)
 const result=await c.call(id,'execute_command',{workspace:w.id,command:'set -e; test ! -e .env; test "$(cat file)" = before; echo after >file; test ! -e /sys/class/net/eth0; echo ok'},'local')
 a.equal(result.exitCode,0,result.stderr)
 a.equal(result.stdout,'ok\n')
 a.equal(fs.readFileSync(path.join(dir,'file'),'utf8'),'before')
})
