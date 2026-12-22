const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {helper,workspace}=require('../src/files/files.cjs')

test('snapshot returns workspace-relative entries with high-precision mtime, tracks changes, and supports preview',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-snap-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'Snap')
 const run=(p,extra={})=>helper(w,{op:'snapshot',path:p,...extra})

 fs.mkdirSync(path.join(dir,'sub','nested'),{recursive:true})
 fs.writeFileSync(path.join(dir,'a.txt'),'alpha')
 fs.writeFileSync(path.join(dir,'sub','nested','b.txt'),'beta-123')

 // Sensitive paths, symlinks, and hardlinks must be excluded
 fs.writeFileSync(path.join(dir,'.env'),'SECRET=1')
 fs.mkdirSync(path.join(dir,'.ssh'),{recursive:true})
 fs.writeFileSync(path.join(dir,'.ssh','id_rsa'),'key')
 fs.mkdirSync(path.join(dir,'node_modules','pkg'),{recursive:true})
 fs.writeFileSync(path.join(dir,'node_modules','pkg','x.js'),'js')
 fs.symlinkSync(path.join(dir,'a.txt'),path.join(dir,'sym.txt'))
 fs.symlinkSync(path.join(dir,'sub'),path.join(dir,'sym-dir'),'junction')
 fs.writeFileSync(path.join(dir,'hl1.txt'),'hard')
 fs.linkSync(path.join(dir,'hl1.txt'),path.join(dir,'hl2.txt'))

 const first=await run('.')
 a.equal(first.partial,false)
 a.deepEqual(first.entries.map(e=>e.path),['a.txt','sub','sub/nested','sub/nested/b.txt'])
 const entryA=first.entries[0]
 a.equal(entryA.folder,false)
 a.equal(entryA.size,5)
 a.ok(Number.isFinite(Date.parse(entryA.modified)))
 a.equal(first.entries[1].folder,true)

 // Subdirectory snapshot still reports workspace-relative paths
 const sub=await run('sub')
 a.equal(sub.partial,false)
 a.deepEqual(sub.entries.map(e=>e.path),['sub/nested','sub/nested/b.txt'])

 // Polling detects added, modified, and removed entries
 fs.writeFileSync(path.join(dir,'a.txt'),'alpha-updated')
 const future=new Date(Date.now()+2000)
 fs.utimesSync(path.join(dir,'a.txt'),future,future)
 fs.writeFileSync(path.join(dir,'sub','added.txt'),'new')
 fs.unlinkSync(path.join(dir,'sub','nested','b.txt'))

 const second=await run('.')
 a.deepEqual(second.entries.map(e=>e.path),['a.txt','sub','sub/added.txt','sub/nested'])
 a.equal(second.entries[0].size,13)
 a.notEqual(second.entries[0].modified,entryA.modified)

 // Preview mode returns parent without entries and pins parent
 const preview=await run('sub',{preview:true})
 a.ok(typeof preview.parent==='string'&&preview.parent.length>0)
 a.equal(preview.entries,undefined)
 a.equal((await run('sub',{parent:preview.parent})).partial,false)
 await a.rejects(run('sub',{parent:'stale-parent'}),/Parent directory changed/i)

 // Rejects file targets, excluded paths, traversal, and symlinked directories
 await a.rejects(run('a.txt'),/directory/i)
 for(const bad of ['../','.ssh','sym-dir','node_modules']){
  await a.rejects(run(bad))
 }
})

test('snapshot caps entries and directory depth with partial flag',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-snapcap-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'SnapCap')
 const run=(p,extra={})=>helper(w,{op:'snapshot',path:p,...extra})

 fs.mkdirSync(path.join(dir,'many'),{recursive:true})
 for(let i=0;i<10;i++)fs.writeFileSync(path.join(dir,'many',`f${i}.txt`),'x')
 const capped=await run('many',{maxFiles:4})
 a.equal(capped.partial,true)
 a.equal(capped.entries.length,4)

 let deep=path.join(dir,'deep')
 for(let i=0;i<50;i++)deep=path.join(deep,'d')
 fs.mkdirSync(deep,{recursive:true})
 fs.writeFileSync(path.join(deep,'leaf.txt'),'x')
 const deepRes=await run('deep')
 a.equal(deepRes.partial,true)
})
