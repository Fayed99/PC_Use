'use strict'
const {test}=require('node:test'),a=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {RegistryCatalog}=require('../src/integrations/registry-catalog.cjs')
const entry=(name='docs',version='1')=>({
 server:{name:'org.example/'+name,version,description:'Local notes',remotes:[{type:'streamable-http',url:'https://example.org/mcp'}],secret:'SECRET'},
 _meta:{'io.modelcontextprotocol.registry/official':{status:'active',isLatest:true}}
})
const page=(servers,nextCursor)=>({servers,metadata:{count:servers.length,...(nextCursor?{nextCursor}:{})}})
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pc-registry-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const file=path.join(dir,'registry.json')
 const requests=[],responses=[]
 const fetchPage=async opts=>{
  requests.push(opts)
  if(!responses.length)throw Error('SECRET offline')
  return responses.shift()
 }
 const make=()=>new RegistryCatalog(file,fetchPage)
 const catalog=make()
 const browse=(action,search='')=>catalog.browse({action,search})
 return {file,catalog,browse,make,requests,responses}
}
test('opening the registry is local, with explicit refresh, filtered caching and offline fallback',async t=>{
 const {requests,responses,browse,file,make}=setup(t)
 a.equal((await browse('cached')).updatedAt,0)
 a.equal(requests.length,0)
 responses.push(page([entry(),{server:{name:'bad'}}],'cursor:1'))
 const result=await browse('refresh')
 a.equal(result.items.length,1)
 a.equal(result.hasMore,true)
 a.ok(result.updatedAt)
 a.equal(result.stale,false)
 a.doesNotMatch(fs.readFileSync(file,'utf8'),/SECRET/)
 const fresh=make()
 a.deepEqual((await fresh.browse({action:'cached',search:''})).items,result.items)
 a.equal(requests.length,1)
 const offline=await browse('refresh')
 a.equal(offline.stale,true)
 a.deepEqual(offline.items,result.items)
 a.doesNotMatch(JSON.stringify(offline),/SECRET/)
})
test('pages preserve order, replace duplicate names, stop cursor loops and reset on refresh',async t=>{
 const {browse,requests,responses}=setup(t)
 responses.push(page([entry()],'c:1'),page([entry('docs','2'),entry('files')],'c:2'),page([entry('tools')],'c:1'))
 await browse('refresh')
 const next=await browse('more')
 a.deepEqual(next.items.map(r=>r.version),['2','1'])
 a.equal(requests[1].cursor,'c:1')
 a.equal((await browse('more')).hasMore,false)
 await a.rejects(browse('more'))
 responses.push(page([entry('new')]))
 a.equal((await browse('refresh')).items.length,1)
})
test('online search stays separate from disk, accepts no destination or cursor and never leaks failed queries',async t=>{
 const {file,catalog,browse,responses,requests}=setup(t)
 for(const args of [{action:'more',cursor:'other',search:''},{action:'refresh',url:'https://example.org'},{action:'refresh',search:'x'},{action:'install',search:''}])await a.rejects(catalog.browse(args))
 a.equal(requests.length,0)
 responses.push(page([entry()]),page([entry('privatequery')],'next'))
 await browse('refresh')
 const result=await browse('refresh','privatequery')
 a.equal(requests[1].search,'privatequery')
 a.equal(result.items[0].name,'org.example/privatequery')
 a.doesNotMatch(fs.readFileSync(file,'utf8'),/privatequery/)
 a.equal((await browse('cached')).items[0].name,'org.example/docs')
 await a.rejects(browse('more','unrelated'))
 await a.rejects(browse('refresh','missing'),err=>!err.message.includes('SECRET'))
})
test('corrupt cache, oversized files and invalid remote pages fail closed',async t=>{
 const {file,make,browse,responses}=setup(t)
 for(const text of ['{','x'.repeat(5*1024*1024),JSON.stringify({items:[{name:'evil'}],updatedAt:1})]){
  fs.writeFileSync(file,text)
  a.deepEqual((await make().browse({action:'cached',search:''})).items,[])
 }
 responses.push(page([entry()]),{servers:'bad'},page([entry()],'a'.repeat(2000)))
 await browse('refresh')
 for(let i=0;i<2;i++)a.equal((await browse('refresh')).stale,true)
})
test('cannot issue overlapping refreshes',async()=>{
 let finish
 const c=new RegistryCatalog(null,()=>new Promise(resolve=>{finish=resolve}))
 const first=c.browse({action:'refresh',search:''})
 await a.rejects(c.browse({action:'refresh',search:''}))
 finish(page([]))
 a.deepEqual((await first).items,[])
})
test('malformed refresh preserves good data and pagination cannot make old pages look fresh',async t=>{
 const {browse,make,responses,file}=setup(t)
 responses.push(page([entry()],'c1'),page([{}]),page([entry('second')]))
 const first=await browse('refresh')
 const fallback=await browse('refresh')
 a.equal(fallback.stale,true)
 a.deepEqual(fallback.items,first.items)
 const data=JSON.parse(fs.readFileSync(file,'utf8'))
 data.updatedAt-=7200000
 fs.writeFileSync(file,JSON.stringify(data))
 const next=await make().browse({action:'more',search:''})
 a.equal(next.items.length,2)
 a.equal(next.stale,true)
})
