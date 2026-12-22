'use strict'
// Explicit integration test only. Never contact listed servers or fetch packages.
const {test}=require('node:test'),a=require('node:assert/strict')
const {RegistryCatalog}=require('../src/integrations/registry-catalog.cjs')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
test('official registry discovery, pagination, offline reload and online search',{timeout:45000},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pc-registry-live-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const file=path.join(dir,'cache.json'),catalog=new RegistryCatalog(file)
 const first=await catalog.browse({action:'refresh',search:''})
 a.ok(first.items.length>0&&first.hasMore&&!first.stale)
 const second=await catalog.browse({action:'more',search:''})
 a.ok(second.items.length>first.items.length&&!second.stale)
 const disk=new RegistryCatalog(file,()=>{throw Error('Offline')})
 a.deepEqual((await disk.browse({action:'cached',search:''})).items,second.items)
 const result=await catalog.browse({action:'refresh',search:'github'})
 a.ok(result.items.some(item=>item.name.toLowerCase().includes('github')))
 t.diagnostic('Loaded '+second.items.length+' listings across two pages and '+result.items.length+' search results.')
})
