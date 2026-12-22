const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {Control}=require('../src/core/control.cjs')

async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pc-permissions-'))
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
 const c=new Control(),w=await c.add(root)
 const rules={[w.id]:{create:'ask',browser:'ask'}}
 const x=await c.save({name:'First',rules}),y=await c.save({name:'Second',rules})
 c.pause(false)
 const create=id=>c.call(id,'create',{workspace:w.id,path:'note',text:'sample'},'local')
 return {c,w,x,y,create,root}
}

test('invalid sharing and approval messages cannot resume or consume a request',async t=>{
 const {c,x,create}=await fixture(t)
 c.pause(true)
 assert.throws(()=>c.pause(null),/boolean/)
 assert.equal(c.paused,true)
 c.pause(false)
 const {pending}=await create(x.id)
 await assert.rejects(c.decide(pending,'false'),/boolean/)
 assert.ok(c.queue.has(pending))
 assert.deepEqual(await c.decide(pending,false),{error:'Denied'})
})

test('editing a time limit cannot restore permissions after expiry',async t=>{
 const {c,x,y,w}=await fixture(t)
 x.expiresAt=Date.now()-1
 c.limitAccess(x.id,0)
 assert.deepEqual(c.locations(x.id),[])
 assert.equal(c.locations(y.id)[0].id,w.id)
})

test('expiry while an approved change waits cancels only that connection',async t=>{
 const {c,x,y,create,root}=await fixture(t)
 const first=await create(x.id),second=await create(y.id)
 let resume
 c.tail=new Promise(resolve=>{resume=resolve})
 const decision=c.decide(first.pending,true)
 x.expiresAt=Date.now()-1
 resume()
 assert.ok((await decision).error)
 assert.equal(fs.existsSync(path.join(root,'note')),false)
 assert.equal(c.done.has(first.pending),false)
 assert.equal(c.queue.has(second.pending),true)
})

for(const mode of ['trust','connection']){
 test(mode+' expiry during a browser request withholds output before the timer runs',async t=>{
  const {c,x,w}=await fixture(t)
  c.startTrust({id:x.id,minutes:15,tools:[[w.id,'browser']]})
  c.browseWeb=async()=>{
   if(mode==='trust')c.trust.get(x.id).until=Date.now()-1
   else x.expiresAt=Date.now()-1
   return {text:'private'}
  }
  await assert.rejects(c.call(x.id,'browser',{workspace:w.id,action:'list'},'local'),/Policy changed/)
  assert.equal(c.trust.has(x.id),false)
 })
}
