const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {helper,workspace}=require('../src/files/files.cjs')

function crc32(buf){
 let c=0xffffffff
 for(const b of buf){
  c^=b
  for(let k=0;k<8;k++)c=(c>>>1)^(c&1?0xedb88320:0)
 }
 return (c^0xffffffff)>>>0
}

// Build a minimal valid stored (method 0) ZIP buffer with arbitrary entry names and Unix modes.
function makeZip(entries){
 const locals=[],centrals=[]
 let offset=0
 for(const {name,body=Buffer.alloc(0),mode=0o100644} of entries){
  const nameBuf=Buffer.from(name,'utf8')
  const data=Buffer.isBuffer(body)?body:Buffer.from(body,'utf8')
  const crc=crc32(data)
  const local=Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50,0)
  local.writeUInt16LE(20,4)
  local.writeUInt16LE(0,6)
  local.writeUInt16LE(0,8) // store
  local.writeUInt32LE(crc,14)
  local.writeUInt32LE(data.length,18)
  local.writeUInt32LE(data.length,22)
  local.writeUInt16LE(nameBuf.length,26)
  locals.push(local,nameBuf,data)

  const central=Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50,0)
  central.writeUInt16LE((3<<8)|20,4) // Unix creator so external attrs carry POSIX mode
  central.writeUInt16LE(20,6)
  central.writeUInt16LE(0,8)
  central.writeUInt16LE(0,10)
  central.writeUInt32LE(crc,16)
  central.writeUInt32LE(data.length,20)
  central.writeUInt32LE(data.length,24)
  central.writeUInt16LE(nameBuf.length,28)
  central.writeUInt32LE((mode<<16)>>>0,38)
  central.writeUInt32LE(offset,42)
  centrals.push(central,nameBuf)
  offset+=local.length+nameBuf.length+data.length
 }
 const cdBuf=Buffer.concat(centrals)
 const eocd=Buffer.alloc(22)
 eocd.writeUInt32LE(0x06054b50,0)
 eocd.writeUInt16LE(entries.length,8)
 eocd.writeUInt16LE(entries.length,10)
 eocd.writeUInt32LE(cdBuf.length,12)
 eocd.writeUInt32LE(offset,16)
 return Buffer.concat([...locals,cdBuf,eocd])
}

function assertNoStageLeftovers(dir){
 for(const name of fs.readdirSync(dir)){
  a.equal(name.startsWith('.folderport-'),false,`unexpected staging leftover ${name}`)
 }
}

test('compress_zip and extract_zip round-trip, preview, no overwrite, and skip symlinks/sensitive files',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-zip-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'Zip')

 fs.mkdirSync(path.join(dir,'src','sub'),{recursive:true})
 fs.mkdirSync(path.join(dir,'src','empty'),{recursive:true})
 fs.mkdirSync(path.join(dir,'out'),{recursive:true})
 fs.writeFileSync(path.join(dir,'src','hello.txt'),'hello zip world')
 const bin=Buffer.from([0,1,2,3,255])
 fs.writeFileSync(path.join(dir,'src','sub','data.bin'),bin)

 // Sensitive files, symlinks, and hardlinks must be skipped when compressing
 fs.writeFileSync(path.join(dir,'src','.env'),'SECRET=1')
 fs.mkdirSync(path.join(dir,'src','.ssh'),{recursive:true})
 fs.writeFileSync(path.join(dir,'src','.ssh','id_rsa'),'key')
 fs.mkdirSync(path.join(dir,'src','node_modules','pkg'),{recursive:true})
 fs.writeFileSync(path.join(dir,'src','node_modules','pkg','a.js'),'js')
 fs.symlinkSync(path.join(dir,'src','hello.txt'),path.join(dir,'src','sym.txt'))
 fs.symlinkSync(path.join(dir,'src','sub'),path.join(dir,'src','sym-dir'),'junction')
 fs.writeFileSync(path.join(dir,'src','hl1.txt'),'hardlink')
 fs.linkSync(path.join(dir,'src','hl1.txt'),path.join(dir,'src','hl2.txt'))

 // Preview compress_zip does not write destination
 const cPrev=await helper(w,{op:'compress_zip',path:'src',destination:'out/archive.zip',preview:true})
 a.ok(typeof cPrev.parent==='string'&&cPrev.parent.length>0)
 a.equal(cPrev.destination,'out/archive.zip')
 a.equal(fs.existsSync(path.join(dir,'out','archive.zip')),false)
 await a.rejects(helper(w,{op:'compress_zip',path:'src',destination:'out/archive.zip',parent:'stale-parent'}),/Parent directory changed/i)

 // Execute compress_zip
 const comp=await helper(w,{op:'compress_zip',path:'src',destination:'out/archive.zip',parent:cPrev.parent})
 a.equal(comp.compressed,true)
 a.equal(comp.uncompressedBytes,20)
 a.ok(comp.size>0)

 // Refuse overwrite on existing zip
 await a.rejects(helper(w,{op:'compress_zip',path:'src',destination:'out/archive.zip'}),/exists/i)

 // Preview extract_zip does not create destination directory
 const ePrev=await helper(w,{op:'extract_zip',path:'out/archive.zip',destination:'unpacked',preview:true})
 a.ok(typeof ePrev.parent==='string'&&ePrev.parent.length>0)
 a.equal(ePrev.uncompressedBytes,20)
 a.equal(fs.existsSync(path.join(dir,'unpacked')),false)

 // Execute extract_zip
 const ex=await helper(w,{op:'extract_zip',path:'out/archive.zip',destination:'unpacked',parent:ePrev.parent})
 a.equal(ex.extracted,true)
 a.equal(ex.uncompressedBytes,20)
 a.equal(fs.readFileSync(path.join(dir,'unpacked','hello.txt'),'utf8'),'hello zip world')
 a.equal(fs.readFileSync(path.join(dir,'unpacked','sub','data.bin')).equals(bin),true)
 a.equal(fs.statSync(path.join(dir,'unpacked','empty')).isDirectory(),true)
 for(const skipped of ['.env','.ssh','node_modules','sym.txt','sym-dir','hl1.txt','hl2.txt']){
  a.equal(fs.existsSync(path.join(dir,'unpacked',skipped)),false)
 }

 // Refuse overwrite on existing destination directory
 await a.rejects(helper(w,{op:'extract_zip',path:'out/archive.zip',destination:'unpacked'}),/exists/i)

 // Compressing workspace root '.' into 'root.zip' succeeds without self-inclusion
 const rootComp=await helper(w,{op:'compress_zip',path:'.',destination:'root.zip'})
 a.equal(rootComp.compressed,true)
 assertNoStageLeftovers(dir)
 assertNoStageLeftovers(path.join(dir,'out'))
})

test('extract_zip blocks zip slip, symlink entries, sensitive paths, and duplicates with clean rollback',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-zipsec-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const w=await workspace(dir,'ZipSec')

 const cases=[
  ['slip-dotdot',[{name:'../escape.txt',body:'evil'}],/unsafe path/i],
  ['slip-nested',[{name:'a/../../escape.txt',body:'evil'}],/unsafe path/i],
  ['slip-abs',[{name:'/etc/passwd',body:'evil'}],/unsafe path/i],
  ['slip-backslash',[{name:'a\\b.txt',body:'evil'}],/unsafe path/i],
  ['symlink-entry',[{name:'link',body:'/etc/passwd',mode:0o120777}],/symlink/i],
  ['sensitive-env',[{name:'sub/.env',body:'SECRET=1'}],/sensitive/i],
  ['sensitive-ssh',[{name:'.ssh/authorized_keys',body:'ssh-ed25519'}],/sensitive/i],
  ['dup-entry',[{name:'dup.txt',body:'1'},{name:'dup.txt',body:'2'}],/duplicate/i],
  ['collision',[{name:'item',body:'file'},{name:'item/nested.txt',body:'nested'}],/conflicting/i]
 ]

 for(const [name,entries,pattern] of cases){
  const zipName=name+'.zip'
  const dest='out-'+name
  fs.writeFileSync(path.join(dir,zipName),makeZip(entries))
  await a.rejects(helper(w,{op:'extract_zip',path:zipName,destination:dest}),pattern)
  a.equal(fs.existsSync(path.join(dir,dest)),false)
  assertNoStageLeftovers(dir)
 }
})

test('compress_zip and extract_zip enforce entry, uncompressed byte, depth caps and rooted symlink checks',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-zipcaps-'))
 const outside=fs.mkdtempSync(path.join(os.tmpdir(),'fp-zipout-'))
 t.after(()=>{
  fs.rmSync(dir,{recursive:true,force:true})
  fs.rmSync(outside,{recursive:true,force:true})
 })
 const w=await workspace(dir,'ZipCaps')

 fs.mkdirSync(path.join(dir,'many'),{recursive:true})
 for(let i=0;i<6;i++)fs.writeFileSync(path.join(dir,'many',`f${i}.txt`),'a'.repeat(50))

 await a.rejects(helper(w,{op:'compress_zip',path:'many',destination:'cap-entries.zip',maxFiles:3}),/entries/i)
 a.equal(fs.existsSync(path.join(dir,'cap-entries.zip')),false)
 await a.rejects(helper(w,{op:'compress_zip',path:'many',destination:'cap-bytes.zip',maxBytes:120}),/uncompressed/i)
 a.equal(fs.existsSync(path.join(dir,'cap-bytes.zip')),false)

 await helper(w,{op:'compress_zip',path:'many',destination:'ok.zip'})
 await a.rejects(helper(w,{op:'extract_zip',path:'ok.zip',destination:'ex-entries',maxFiles:3}),/entries/i)
 a.equal(fs.existsSync(path.join(dir,'ex-entries')),false)
 await a.rejects(helper(w,{op:'extract_zip',path:'ok.zip',destination:'ex-bytes',maxBytes:120}),/uncompressed/i)
 a.equal(fs.existsSync(path.join(dir,'ex-bytes')),false)

 const deepPath='d/'.repeat(49)+'leaf.txt'
 fs.writeFileSync(path.join(dir,'deep.zip'),makeZip([{name:deepPath,body:'x'}]))
 await a.rejects(helper(w,{op:'extract_zip',path:'deep.zip',destination:'ex-deep'}),/depth/i)
 a.equal(fs.existsSync(path.join(dir,'ex-deep')),false)

 // Rooted symlink and type checks
 fs.symlinkSync(outside,path.join(dir,'sym-out'),'junction')
 fs.symlinkSync(path.join(dir,'ok.zip'),path.join(dir,'sym.zip'))
 await a.rejects(helper(w,{op:'compress_zip',path:'many/f0.txt',destination:'file.zip'}),/directory/i)
 await a.rejects(helper(w,{op:'compress_zip',path:'sym-out',destination:'sym-src.zip'}))
 await a.rejects(helper(w,{op:'compress_zip',path:'many',destination:'sym-out/out.zip'}))
 await a.rejects(helper(w,{op:'extract_zip',path:'sym.zip',destination:'ex-sym'}))
 await a.rejects(helper(w,{op:'extract_zip',path:'ok.zip',destination:'sym-out/ex'}))
 assertNoStageLeftovers(dir)
})
