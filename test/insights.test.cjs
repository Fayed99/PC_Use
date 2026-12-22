const {test}=require('node:test'),a=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {helper,workspace}=require('../src/files/files.cjs')

const sha256=buf=>crypto.createHash('sha256').update(buf).digest('hex')

test('metadata returns file and folder stats without contents, supports preview, and enforces rooted exclusions',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-meta-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const root=path.join(dir,'work')
 fs.mkdirSync(path.join(root,'docs'),{recursive:true})
 const w=await workspace(root,'Meta')
 const run=(p,extra={})=>helper(w,{op:'metadata',path:p,...extra})

 // Binary / NUL-containing file succeeds without reading contents
 const binFile=path.join(root,'docs','blob.BIN')
 fs.writeFileSync(binFile,Buffer.from([0,1,2,3,4,5,6,7]),{mode:0o640})
 const meta=await run('docs/blob.BIN')
 a.equal(meta.path,'docs/blob.BIN')
 a.equal(meta.name,'blob.BIN')
 a.equal(meta.folder,false)
 a.equal(meta.type,'file')
 a.equal(meta.size,8)
 a.equal(meta.extension,'.bin')
 a.equal(meta.text,undefined)
 a.equal(meta.base64,undefined)
 a.ok(Number.isFinite(Date.parse(meta.modified)))
 a.equal(typeof meta.modifiedMs,'number')
 a.equal(typeof meta.permissions,'string')
 a.equal(typeof meta.mode,'string')
 a.equal(typeof meta.readonly,'boolean')
 if(process.platform!=='win32')a.equal(meta.permissions,'0640')

 // Folder and workspace root
 const dirMeta=await run('docs')
 a.equal(dirMeta.folder,true)
 a.equal(dirMeta.type,'folder')
 a.equal(dirMeta.extension,'')
 const rootMeta=await run('.')
 a.equal(rootMeta.folder,true)
 a.equal(rootMeta.path,'.')

 // Preview mode for ask + parent pinning
 const preview=await run('docs/blob.BIN',{preview:true})
 a.ok(typeof preview.parent==='string'&&preview.parent.length>0)
 a.equal(preview.path,'docs/blob.BIN')
 a.equal(preview.folder,false)
 a.equal(preview.size,8)
 a.equal((await run('docs/blob.BIN',{parent:preview.parent})).size,8)
 await a.rejects(run('docs/blob.BIN',{parent:'stale-parent'}),/Parent directory changed/i)

 // Symlinks, hardlinks, sensitive paths, traversal, and root replacement
 fs.mkdirSync(path.join(root,'.ssh'))
 fs.writeFileSync(path.join(root,'.ssh','id_rsa'),'secret')
 fs.writeFileSync(path.join(root,'.env'),'KEY=1')
 fs.symlinkSync(binFile,path.join(root,'sym.bin'))
 fs.symlinkSync(os.tmpdir(),path.join(root,'escape'),'junction')
 fs.linkSync(binFile,path.join(root,'hard.bin'))
 for(const bad of ['../','/','escape','sym.bin','hard.bin','.ssh/id_rsa','.env','missing.txt','a/../docs','x:ads','a\\b']){
  await a.rejects(run(bad))
 }
 fs.unlinkSync(path.join(root,'hard.bin'))

 fs.renameSync(root,path.join(dir,'old'))
 fs.mkdirSync(root)
 await a.rejects(run('.'),/changed/i)
})

test('duplicates recursively groups identical files by sha256, respects exclusions, no symlinks, and preview',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-dup-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'Dup')
 const run=(p,extra={})=>helper(w,{op:'duplicates',path:p,...extra})

 const payloadA=Buffer.from('duplicate payload alpha')
 const payloadB=Buffer.from('duplicate payload beta!!')
 const sameSizeDiff=Buffer.from('different payload alpha')

 fs.mkdirSync(path.join(dir,'a'),{recursive:true})
 fs.mkdirSync(path.join(dir,'b','nested'),{recursive:true})
 fs.mkdirSync(path.join(dir,'c'),{recursive:true})
 fs.writeFileSync(path.join(dir,'a','one.txt'),payloadA)
 fs.writeFileSync(path.join(dir,'b','nested','two.txt'),payloadA)
 fs.writeFileSync(path.join(dir,'b','diff.txt'),sameSizeDiff)
 fs.writeFileSync(path.join(dir,'c','x.bin'),payloadB)
 fs.writeFileSync(path.join(dir,'c','y.bin'),payloadB)
 fs.writeFileSync(path.join(dir,'c','z.bin'),payloadB)
 fs.writeFileSync(path.join(dir,'unique.txt'),'unique-size-only')

 // Exclusions, symlinks, and hardlinks must never appear in results
 fs.mkdirSync(path.join(dir,'.ssh'),{recursive:true})
 fs.writeFileSync(path.join(dir,'.ssh','copy.txt'),payloadA)
 fs.writeFileSync(path.join(dir,'.env'),payloadA)
 fs.mkdirSync(path.join(dir,'node_modules','pkg'),{recursive:true})
 fs.writeFileSync(path.join(dir,'node_modules','pkg','copy.txt'),payloadA)
 fs.writeFileSync(path.join(dir,'cert.pem'),payloadA)
 fs.symlinkSync(path.join(dir,'a','one.txt'),path.join(dir,'sym-file.txt'))
 fs.symlinkSync(path.join(dir,'a'),path.join(dir,'sym-dir'),'junction')
 fs.writeFileSync(path.join(dir,'hl1.txt'),'hardlinked-payload')
 fs.linkSync(path.join(dir,'hl1.txt'),path.join(dir,'hl2.txt'))

 const res=await run('.')
 a.equal(res.path,'.')
 a.equal(res.partial,false)
 a.equal(res.groups.length,2)
 a.equal(res.filesHashed,6)
 a.equal(res.duplicateFiles,3)

 // Sorted by wastedBytes descending
 a.equal(res.groups[0].sha256,sha256(payloadB))
 a.equal(res.groups[0].size,payloadB.length)
 a.equal(res.groups[0].count,3)
 a.equal(res.groups[0].wastedBytes,payloadB.length*2)
 a.deepEqual(res.groups[0].paths,['c/x.bin','c/y.bin','c/z.bin'])

 a.equal(res.groups[1].sha256,sha256(payloadA))
 a.equal(res.groups[1].size,payloadA.length)
 a.equal(res.groups[1].count,2)
 a.equal(res.groups[1].wastedBytes,payloadA.length)
 a.deepEqual(res.groups[1].paths,['a/one.txt','b/nested/two.txt'])

 // Subdirectory scope
 const sub=await run('c')
 a.equal(sub.groups.length,1)
 a.deepEqual(sub.groups[0].paths,['c/x.bin','c/y.bin','c/z.bin'])

 // Preview mode for ask + parent pinning
 const preview=await run('c',{preview:true})
 a.ok(typeof preview.parent==='string'&&preview.parent.length>0)
 a.equal(preview.path,'c')
 a.equal(preview.groups,undefined)
 a.equal((await run('c',{parent:preview.parent})).groups.length,1)
 await a.rejects(run('c',{parent:'stale-parent'}),/Parent directory changed/i)

 // Rejects file targets, excluded paths, traversal, and symlinked dirs
 await a.rejects(run('unique.txt'),/directory/i)
 for(const bad of ['../','.ssh','sym-dir','node_modules']){
  await a.rejects(run(bad))
 }
})

test('duplicates caps files, bytes, and output groups/paths with partial flag',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-dupcaps-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'Caps')
 const run=extra=>helper(w,{op:'duplicates',path:'.',...extra})

 for(let g=0;g<4;g++){
  const payload=String(g).repeat(40+g*20)
  fs.mkdirSync(path.join(dir,'g'+g),{recursive:true})
  for(let i=0;i<4;i++)fs.writeFileSync(path.join(dir,'g'+g,'f'+i+'.txt'),payload)
 }

 const byFiles=await run({maxFiles:5})
 a.equal(byFiles.partial,true)
 a.ok(byFiles.filesScanned<=5)

 const byBytes=await run({maxBytes:120})
 a.equal(byBytes.partial,true)
 a.ok(byBytes.bytesHashed<=120)

 const byOutput=await run({maxGroups:2,maxPaths:2})
 a.equal(byOutput.partial,true)
 a.equal(byOutput.groups.length,2)
 for(const group of byOutput.groups){
  a.equal(group.paths.length,2)
  a.equal(group.count,4)
 }
})
