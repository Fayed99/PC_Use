const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {workspace}=require('../src/files/files.cjs')
const {stageSource}=require('../src/execution/sandbox-source.cjs')

test('stageSource stages files recursively via Go helper, respects exclusions, sets uid-65532-readable perms, and cleans up',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-stage-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 fs.mkdirSync(path.join(dir,'app','sub'),{recursive:true})
 fs.writeFileSync(path.join(dir,'app','hello.txt'),'hello world',{mode:0o600})
 fs.writeFileSync(path.join(dir,'app','run.sh'),'#!/bin/sh\necho ok\n',{mode:0o700})
 fs.writeFileSync(path.join(dir,'app','sub','bin.dat'),Buffer.from([0,1,2,255]),{mode:0o600})

 // Exclusions: .env, .ssh, .git, .pem, symlink must NOT be staged
 fs.writeFileSync(path.join(dir,'app','.env'),'SECRET=1')
 fs.mkdirSync(path.join(dir,'app','.ssh'),{recursive:true})
 fs.writeFileSync(path.join(dir,'app','.ssh','id_rsa'),'private-key')
 fs.mkdirSync(path.join(dir,'app','.git'),{recursive:true})
 fs.writeFileSync(path.join(dir,'app','.git','config'),'git-cfg')
 fs.writeFileSync(path.join(dir,'app','cert.pem'),'pem-data')
 fs.symlinkSync(path.join(dir,'app','hello.txt'),path.join(dir,'app','sym.txt'))

 const w=await workspace(dir,'Stage')
 const staged=await stageSource(w,'app',64)
 t.after(()=>staged.cleanup())

 a.ok(path.isAbsolute(staged.source))
 a.equal(staged.source.startsWith(w.root),false,'staged dir must be outside workspace')
 a.equal(typeof staged.skipped,'number')
 a.equal(fs.readFileSync(path.join(staged.source,'hello.txt'),'utf8'),'hello world')
 a.equal(fs.readFileSync(path.join(staged.source,'run.sh'),'utf8'),'#!/bin/sh\necho ok\n')
 a.deepEqual(fs.readFileSync(path.join(staged.source,'sub','bin.dat')),Buffer.from([0,1,2,255]))

 // Excluded items must not exist in staged dir
 for(const bad of ['.env','.ssh','.git','cert.pem','sym.txt']){
  a.equal(fs.existsSync(path.join(staged.source,bad)),false,`excluded ${bad} must not be staged`)
 }

 if(process.platform!=='win32'){
  const outer=path.dirname(staged.source)
  a.equal(fs.statSync(outer).mode&0o777,0o700)
  a.equal(fs.statSync(staged.source).mode&0o777,0o755)
  a.equal(fs.statSync(path.join(staged.source,'sub')).mode&0o777,0o755)
  a.equal(fs.statSync(path.join(staged.source,'hello.txt')).mode&0o777,0o644)
  const shMode=fs.statSync(path.join(staged.source,'run.sh')).mode&0o777
  a.ok(shMode===0o755||shMode===0o644,`unexpected script mode ${shMode.toString(8)}`)
 }

 // Cleanup removes outer temp directory and is idempotent
 const outer=path.dirname(staged.source)
 await staged.cleanup()
 a.equal(fs.existsSync(outer),false)
 await staged.cleanup()
})

test('stageSource validates inputs, enforces per-file/total/depth/entry bounds, and cleans up on failure or abort',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-stage-lim-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'StageLim')

 // Invalid storageMB and cwd
 await a.rejects(stageSource(w,'.',8),/storageMB/i)
 await a.rejects(stageSource(w,'.',4096),/storageMB/i)
 await a.rejects(stageSource(w,'../escape',64),/Invalid/i)
 await a.rejects(stageSource(w,'missing-dir',64))

 // Pre-aborted signal rejects cleanly
 const ac=new AbortController()
 ac.abort()
 await a.rejects(stageSource(w,'.',64,ac.signal),/cancel/i)

 // Per-file 4 MiB cap
 fs.mkdirSync(path.join(dir,'bigfile'),{recursive:true})
 fs.writeFileSync(path.join(dir,'bigfile','huge.bin'),Buffer.alloc(4*1024*1024+1,1))
 await a.rejects(stageSource(w,'bigfile',64),/4 MiB/i)

 // Total size cap: storageMB=16 => min(16/2, 64) = 8 MiB
 fs.mkdirSync(path.join(dir,'toobig'),{recursive:true})
 const chunk3MB=Buffer.alloc(3*1024*1024,2)
 fs.writeFileSync(path.join(dir,'toobig','a.bin'),chunk3MB)
 fs.writeFileSync(path.join(dir,'toobig','b.bin'),chunk3MB)
 fs.writeFileSync(path.join(dir,'toobig','c.bin'),chunk3MB)
 await a.rejects(stageSource(w,'toobig',16),/limit/i)

 // Depth cap (depth 16)
 let deep=path.join(dir,'deep')
 for(let i=0;i<18;i++)deep=path.join(deep,'d')
 fs.mkdirSync(deep,{recursive:true})
 fs.writeFileSync(path.join(deep,'leaf.txt'),'x')
 await a.rejects(stageSource(w,'deep',64),/depth/i)

 // Max 1024 entries cap (tested via injected helper mock without creating 1025 host files)
 const fakeItems=Array.from({length:100},(_,i)=>({path:`f${i}.txt`,folder:false,size:1}))
 let calls=0
 await a.rejects(stageSource(w,'.',64,undefined,{
  async helper(_,req){
   if(req.op==='browse'){
    calls++
    return {items:fakeItems.map((it,i)=>({...it,path:`p${calls}_${i}.txt`})),partial:true}
   }
   return {base64:Buffer.from('a').toString('base64'),size:1,offset:0,length:1,eof:true}
  }
 }),/1024/)
})
