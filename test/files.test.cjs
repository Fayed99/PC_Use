const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {helper,runCommand,workspace}=require('../src/files/files.cjs')
test('file contracts, version conflicts and rooted access',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'Work')
 const run=(op,p,extra={})=>helper(w,{op,path:p,...extra})
 await run('create','demo',{folder:true})
 await run('create','demo/test.txt',{text:'green sky'})
 await a.rejects(run('create','demo/test.txt',{text:'oops'}))
 await a.rejects(run('write','absent',{text:'oops',version:'123'}))
 const r=await run('read','demo/test.txt')
 a.equal(r.text,'green sky')
 await run('modify','demo/test.txt',{version:r.version,find:'green',text:'blue'})
 await a.rejects(run('write','demo/test.txt',{text:'stale',version:r.version}))
 a.equal((await run('read','demo/test.txt')).text,'blue sky')
 a.deepEqual((await run('search','.',{query:'blue',content:true})).items.map(i=>i.path),['demo/test.txt'])
 a.equal((await run('browse','.')).items[0].path,'demo')
 fs.symlinkSync(os.tmpdir(),dir+'/escape','junction')
 for(const p of ['../','/','escape','.ssh','a/../demo','x:ads','a\\b'])await a.rejects(run('browse',p))
 fs.linkSync(dir+'/demo/test.txt',dir+'/double')
 await a.rejects(run('read','double'))
 fs.unlinkSync(dir+'/double')
 fs.renameSync(dir+'/demo',dir+'/old')
 fs.symlinkSync(os.tmpdir(),dir+'/demo','junction')
 await a.rejects(run('create','demo/never-create-this',{text:'x'}))
})
test('versioned writes preserve permissions and reject ambiguous, whole-file and stale edits',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-edit-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir),name='notes 夏.txt',file=path.join(dir,name)
 const run=(op,extra)=>helper(w,{op,path:name,...extra})
 fs.writeFileSync(file,'one one two',{mode:0o640})
 const mode=fs.statSync(file).mode
 const {version,text}=await run('read')
 for(const find of ['','one','missing',text]){
  await a.rejects(run('modify',{find,text:'no',version}),/unique, partial/)
 }
 a.equal(fs.readFileSync(file,'utf8'),text)
 a.deepEqual(await run('write',{version,text:'three two 🌳'}),{updated:true})
 await a.rejects(run('modify',{version,find:'two',text:'four'}),/conflict/)
 a.equal(fs.readFileSync(file,'utf8'),'three two 🌳')
 a.equal(fs.statSync(file).mode,mode)
})
test('bounded text, private folders, search pages and root replacement',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-limit-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const root=dir+'/work'
 fs.mkdirSync(root)
 const w=await workspace(root)
 const run=(op,p,extra={})=>helper(w,{op,path:p,...extra})
 fs.writeFileSync(root+'/big',Buffer.alloc(1048577,97))
 fs.writeFileSync(root+'/binary','a\0b')
 await a.rejects(run('read','big'),/1 MiB/)
 await a.rejects(run('read','binary'),/UTF-8/)
 fs.mkdirSync(root+'/.ssh')
 fs.writeFileSync(root+'/.ssh/found-secret','no')
 for(let i=0;i<103;i++)fs.writeFileSync(root+'/found-'+i,'yes')
 const list=offset=>run('search','.',{query:'found',offset})
 const first=await list(0),second=await list(100)
 a.equal(first.items.length,100)
 a.equal(first.partial,true)
 a.equal(second.items.length,3)
 a.equal(new Set([...first.items,...second.items].map(i=>i.path)).size,103)
 fs.renameSync(root,dir+'/old');fs.mkdirSync(root)
 await a.rejects(run('browse','.'),/changed/)
})
test('native Trash adapter rolls back safely and retains originals on collision',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fp-trash-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const w=await workspace(root),target=root+'/abc.txt'
 fs.writeFileSync(target,'original')
 const remove=async trash=>{
  const {version}=await helper(w,{op:'read',path:'abc.txt'})
  return helper(w,{op:'delete',path:'abc.txt',version},trash)
 }
 await a.rejects(remove(()=>{throw Error()}),/restored/)
 a.equal(fs.readFileSync(target,'utf8'),'original')
 let retained
 await a.rejects(remove(item=>{retained=item;fs.writeFileSync(target,'replacement');throw Error()}),/recovery/)
 a.equal(fs.readFileSync(retained,'utf8'),'original')
 a.equal(fs.readFileSync(target,'utf8'),'replacement')
 await a.rejects(helper(w,{op:'read',path:path.relative(w.root,retained)}))
 a.ok((await remove(item=>fs.renameSync(item,root+'/moved'))).trashed)
 a.equal(fs.readFileSync(root+'/moved','utf8'),'replacement')
})
test('Linux system Trash records the original path and refuses unsafe destinations',{skip:process.platform!=='linux'},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fp-xdg-'))
 const old=process.env.XDG_DATA_HOME
 process.env.XDG_DATA_HOME=root+'/data'
 t.after(()=>{
  if(old===undefined)delete process.env.XDG_DATA_HOME;else process.env.XDG_DATA_HOME=old
  fs.rmSync(root,{recursive:true,force:true})
 })
 const w=await workspace(root),name='one file.txt',file=root+'/'+name,bin=root+'/data/Trash'
 fs.writeFileSync(file,'original')
 const {version}=await helper(w,{op:'read',path:name})
 const remove=()=>helper(w,{op:'delete',path:name,version})
 fs.mkdirSync(bin,{recursive:true,mode:0o755})
 fs.chmodSync(bin,0o755)
 await a.rejects(remove(),/private/)
 a.equal(fs.readFileSync(file,'utf8'),'original')
 fs.chmodSync(bin,0o700)
 a.ok((await remove()).trashed)
 a.equal(fs.existsSync(file),false)
 const info=fs.readFileSync(bin+'/info/'+name+'.trashinfo','utf8')
 a.equal(decodeURIComponent(info.match(/^Path=(.+)$/m)[1]),file)
 a.equal(fs.readFileSync(bin+'/files/'+name,'utf8'),'original')
})

test('copy_file, move_file, rename_file, read_image, read_binary, extract_document, and runCommand',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'fp-ops-'))
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
 const dirA=path.join(base,'a'),dirB=path.join(base,'b')
 fs.mkdirSync(path.join(dirA,'nested'),{recursive:true})
 fs.mkdirSync(dirB,{recursive:true})
 const wA=await workspace(dirA,'A'),wB=await workspace(dirB,'B')

 // read_image rejects non-image and reads valid PNG
 fs.writeFileSync(path.join(dirA,'notimg.txt'),'just text')
 await a.rejects(helper(wA,{op:'read_image',path:'notimg.txt'}),/supported image/i)
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64')
 fs.writeFileSync(path.join(dirA,'dot.png'),png)
 const img=await helper(wA,{op:'read_image',path:'dot.png'})
 a.equal(img.mimeType,'image/png')
 a.equal(img.base64,png.toString('base64'))

 // copy_file + refuse overwrite + cross-workspace move_file
 a.equal((await helper(wA,{op:'copy_file',path:'dot.png',destination:'nested/dot2.png'})).copied,true)
 await a.rejects(helper(wA,{op:'copy_file',path:'dot.png',destination:'nested/dot2.png'}),/exists/i)
 a.equal((await helper(wA,{op:'move_file',path:'nested/dot2.png',destination:'moved.png',destRoot:wB.root,destID:wB.identity})).moved,true)
 a.equal(fs.existsSync(path.join(dirA,'nested/dot2.png')),false)
 a.equal(fs.readFileSync(path.join(dirB,'moved.png')).equals(png),true)

 // rename_file on folder and refuse sensitive rename
 a.equal((await helper(wA,{op:'rename_file',path:'nested',newName:'renamed-dir'})).renamed,true)
 a.equal(fs.existsSync(path.join(dirA,'renamed-dir')),true)
 await a.rejects(helper(wA,{op:'rename_file',path:'notimg.txt',newName:'.env'}),/Invalid new name/i)

 // extract_document on minimal PDF + RTF
 const minPdf='%PDF-1.4\n1 0 obj\n<< /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (Hello PDF World) Tj ET\nendstream\nendobj\n%%EOF\n'
 fs.writeFileSync(path.join(dirA,'sample.pdf'),minPdf)
 const pdf=await helper(wA,{op:'extract_document',path:'sample.pdf'})
 a.equal(pdf.format,'pdf')
 a.match(pdf.text,/Hello PDF World/)

 fs.writeFileSync(path.join(dirA,'sample.rtf'),'{\\rtf1\\ansi Hello \\par RTF World}')
 const rtf=await helper(wA,{op:'extract_document',path:'sample.rtf'})
 a.match(rtf.text,/Hello/)
 a.match(rtf.text,/RTF World/)

 // runCommand executes in workspace cwd and respects timeout
 const res=await runCommand(wA,{command:process.platform==='win32'?'cd':'pwd',cwd:'renamed-dir',timeoutMs:5000})
 a.equal(res.exitCode,0)
 a.equal(res.stdout.trim(),path.join(wA.root,'renamed-dir'))
 await a.rejects(runCommand(wA,{command:process.platform==='win32'?'cd':'pwd',cwd:'../b'}),/allowed scope/i)

 // configurable limits override default 1 MiB text cap
 const bigText='x'.repeat(1.5*1024*1024)
 fs.writeFileSync(path.join(dirA,'big.txt'),bigText)
 await a.rejects(helper(wA,{op:'read',path:'big.txt'}),/1 MiB/i)
 const okBig=await helper(wA,{op:'read',path:'big.txt',limits:{textMB:2}})
 a.equal(okBig.text.length,bigText.length)
})
