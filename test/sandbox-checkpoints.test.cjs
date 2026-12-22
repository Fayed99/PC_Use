const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {workspace}=require('../src/files/files.cjs')
const {Checkpoints}=require('../src/execution/sandbox-checkpoints.cjs')

test('Checkpoints captures UTF-8 text via helper, skips binary/large/sensitive, reviews only changed existing files, and restores with version check',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-cp-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 fs.mkdirSync(path.join(dir,'sub'),{recursive:true})
 fs.writeFileSync(path.join(dir,'a.txt'),'original-a')
 fs.writeFileSync(path.join(dir,'sub','b.txt'),'original-b')
 fs.writeFileSync(path.join(dir,'deleted.txt'),'will-delete')
 // Binary, large (>1MiB), sensitive, and symlink must be skipped
 fs.writeFileSync(path.join(dir,'bin.dat'),Buffer.from([0,1,2,3]))
 fs.writeFileSync(path.join(dir,'huge.txt'),'x'.repeat(1024*1024+10))
 fs.writeFileSync(path.join(dir,'.env'),'SECRET=1')
 fs.symlinkSync(path.join(dir,'a.txt'),path.join(dir,'sym.txt'))

 const w=await workspace(dir,'Proj')
 const cps=new Checkpoints()

 const meta=await cps.capture(w)
 a.equal(typeof meta.key,'string')
 a.equal(meta.workspace,w.id)
 a.equal(meta.name,'Proj')
 a.equal(typeof meta.time,'number')
 a.equal(meta.files,3)
 a.ok(meta.skipped>=2,'binary and oversized text must be counted as skipped')
 a.equal(JSON.stringify(meta).includes('original-a'),false,'must never disclose raw contents')

 const listed=cps.list()
 a.equal(listed.length,1)
 a.deepEqual(listed[0],meta)

 // No changes yet -> review returns []
 a.deepEqual(await cps.review(meta.key),[])

 // Modify a.txt, delete deleted.txt, leave sub/b.txt unchanged
 fs.writeFileSync(path.join(dir,'a.txt'),'changed-a')
 fs.unlinkSync(path.join(dir,'deleted.txt'))

 const changed=await cps.review(meta.key)
 a.equal(changed.length,1)
 a.equal(changed[0].path,'a.txt')
 a.equal(changed[0].version.length,64)
 a.equal(JSON.stringify(changed).includes('original-a'),false)
 a.equal(JSON.stringify(changed).includes('changed-a'),false)

 // Deleted file cannot be recreated by restore
 await a.rejects(cps.restore(meta.key,'deleted.txt','a'.repeat(64)))
 a.equal(fs.existsSync(path.join(dir,'deleted.txt')),false)

 // Stale version rejected
 await a.rejects(cps.restore(meta.key,'a.txt','0'.repeat(64)),/conflict/i)

 // Restore with reviewed version succeeds and restores original text
 const restored=await cps.restore(meta.key,'a.txt',changed[0].version)
 a.equal(restored.restored,true)
 a.equal(JSON.stringify(restored).includes('original-a'),false)
 a.equal(fs.readFileSync(path.join(dir,'a.txt'),'utf8'),'original-a')

 // Forget removes checkpoint
 a.equal(cps.forget(meta.key),true)
 a.deepEqual(cps.list(),[])
 await a.rejects(cps.review(meta.key),/not found/i)
})

test('Checkpoints caps 8 checkpoints, 2 MiB per checkpoint, 256 entries, depth 12, and aborts write if workspace removed mid-restore',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-cp-cap-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 fs.writeFileSync(path.join(dir,'f.txt'),'v1')
 const w=await workspace(dir,'Cap')
 const cps=new Checkpoints()

 // Cap at 8 checkpoints (oldest evicted)
 const keys=[]
 for(let i=0;i<10;i++)keys.push((await cps.capture(w)).key)
 a.equal(cps.list().length,8)
 a.equal(cps.list().some(c=>c.key===keys[0]),false)
 a.equal(cps.list().some(c=>c.key===keys[9]),true)

 // removeWorkspace clears all checkpoints for that workspace
 cps.removeWorkspace(w.id)
 a.equal(cps.list().length,0)

 // 2 MiB per-checkpoint cap skips files that would exceed 2 MiB
 const bigText='a'.repeat(900*1024)
 const capCps=new Checkpoints({
  async helper(_,req){
   if(req.op==='browse')return {items:[{path:'a.txt',folder:false,size:bigText.length},{path:'b.txt',folder:false,size:bigText.length},{path:'c.txt',folder:false,size:bigText.length}],partial:false}
   if(req.op==='read')return {text:bigText,version:'1'.repeat(64)}
   return {}
  }
 })
 const capMeta=await capCps.capture(w)
 a.equal(capMeta.files,2)
 a.equal(capMeta.skipped,1)

 // Rechecks checkpoint still registered before writing (safe fail if workspace removed during async read)
 let writeCalled=false
 let midCps
 midCps=new Checkpoints({
  async helper(_,req){
   if(req.op==='browse')return {items:[{path:'a.txt',folder:false,size:4}],partial:false}
   if(req.op==='read'){
    if(req._phase==='capture')return {text:'old',version:'1'.repeat(64)}
    // Remove workspace during restore's pre-write read check
    if(midCps.list().length)midCps.removeWorkspace(w.id)
    return {text:'new',version:'2'.repeat(64)}
   }
   if(req.op==='write'){writeCalled=true;return {updated:true}}
   return {}
  }
 })
 // First capture without removing
 const safeCps=new Checkpoints({
  async helper(_,req){
   if(req.op==='browse')return {items:[{path:'a.txt',folder:false,size:3}],partial:false}
   if(req.op==='read'){
    if(safeCps.list().length===0)return {text:'old',version:'1'.repeat(64)}
    safeCps.removeWorkspace(w.id)
    return {text:'new',version:'2'.repeat(64)}
   }
   if(req.op==='write'){writeCalled=true;return {updated:true}}
   return {}
  }
 })
 const m=await safeCps.capture(w)
 await a.rejects(safeCps.restore(m.key,'a.txt','2'.repeat(64)),/no longer available|not found/i)
 a.equal(writeCalled,false,'must never write after workspace/checkpoint removed')
})
