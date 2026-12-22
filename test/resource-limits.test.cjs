const {test}=require('node:test')
const a=require('node:assert/strict')
const {Control}=require('../src/core/control.cjs')
function setup(){
 const c=new Control()
 c.data.folders.push({id:'w',name:'Fixture'})
 for(const id of ['a','b','c'])c.data.clients.push({id,name:id,rules:{w:{browser:'allow'}}})
 c.pause(false)
 c.upstreams.allowed=()=>({tools:new Map([['sample',[]]])})
 return c
}
const request=(c,id,channel)=>c.upstreams.request(id,channel,{server:'fixture',tool:'sample'}).pending

test('connection and global approval quotas include upstream tools and free slots on denial',async()=>{
 const c=setup()
 const key=request(c,'a','first')
 for(let i=1;i<10;i++)request(c,'a','first')
 a.throws(()=>request(c,'a','second'),/queue full/i)
 for(let i=0;i<10;i++)request(c,'b','other')
 a.throws(()=>request(c,'c','third'),/queue full/i)
 await c.decide(key,false)
 a.ok(request(c,'a','second'))
})

test('busy decisions remain pending and active slots are shared across channels and device calls',async()=>{
 const c=setup()
 const key=request(c,'a','first')
 const gate=Promise.withResolvers()
 c.browseWeb=()=>gate.promise
 const call=(id,channel)=>c.call(id,'browser',{workspace:'w',action:'list'},channel)
 const running=Array.from({length:5},()=>call('a','first'))
 c.shareDevices('a',{call:async()=>({}),close:async()=>{}})
 try{
  await a.rejects(c.decide(key,true),/busy/i)
  a.ok(c.queue.has(key))
  await a.rejects(c.deviceCall('a','other','devices',{}),/busy/i)
  a.equal(c.deviceGrants.get('a').channel,undefined)
  const other=call('b','other')
  a.equal(c.active.size,6)
  gate.resolve({})
  await other
 }finally{gate.resolve({});await Promise.all(running)}
 a.equal(c.active.size,0)
 c.upstreams.run=async()=>({ok:true})
 a.deepEqual(await c.decide(key,true),{ok:true})
})

test('completed results evict the oldest from a noisy connection first',()=>{
 const c=setup()
 c.finish('other',{id:'b'},{ok:true})
 for(let i=0;i<13;i++)c.finish(i,{id:'a',channel:String(i)},{ok:true})
 a.equal(c.done.size,13)
 a.ok(c.done.has('other'))
 a.equal(c.done.has(0),false)
 a.ok(c.done.has(12))
})

test('retained result budget evicts stale data before the count cap',()=>{
 const c=setup()
 const text='x'.repeat(1024*1024)
 const result={nested:Array(40).fill(text)}
 for(let i=0;i<5;i++)c.finish(i,{id:'a'},result)
 a.equal(c.done.has(0),false)
 a.equal(c.done.get(4).result,result)
 c.finish('oversized',{id:'a'},{nested:Array(300).fill(text)})
 a.match(c.done.get('oversized').result.error,/too large/i)
})

test('workflow steps share execution capacity and release it after failure',async()=>{
 const c=setup()
 const gate=Promise.withResolvers()
 c.run=()=>gate.promise
 const step=id=>c.workflows.step({id,workspace:'w',expiresAt:Date.now()+60000},{channel:'workflow',outputs:new Map()},{op:'read',path:'note'})
 const pending=Promise.allSettled(['a','b'].flatMap(id=>Array.from({length:5},()=>step(id))))
 try{
  a.equal(c.active.size,10)
  await a.rejects(step('c'),/busy/i)
 }finally{gate.reject(Error('fixture failure'));await pending}
 a.equal(c.active.size,0)
})

test('concurrent previews recheck remaining approval capacity before enqueueing',async()=>{
 const c=setup()
 c.client('a').rules.w.copy_file='ask'
 for(let i=0;i<9;i++)request(c,'a','first')
 const gate=Promise.withResolvers()
 c.bulk=()=>gate.promise
 const call=()=>c.call('a','bulk_files',{workspace:'w',items:[{op:'copy_file',path:'file',destination:'copy'}]},'other')
 const pending=Promise.allSettled([call(),call()])
 gate.resolve({})
 const results=await pending
 a.equal(results.filter(r=>r.value?.pending).length,1)
 a.match(results.find(r=>r.status==='rejected').reason.message,/queue full/i)
 a.equal(c.queue.size,10)
})
