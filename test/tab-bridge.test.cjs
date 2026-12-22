const {test}=require('node:test'),a=require('node:assert/strict')
const {once}=require('node:events'),{WebSocket}=require('ws')
const {createHmac,randomUUID}=require('node:crypto')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {Control}=require('../src/core/control.cjs')
const {startTabBridge}=require('../src/desktop/tab-bridge.cjs')
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pc-tab-'))
 const c=new Control()
 const folder=async n=>{const p=path.join(root,n);fs.mkdirSync(p);return c.add(p)}
 const w=await folder('project'),other=await folder('personal')
 const rules={[w.id]:{browser:'allow'},[other.id]:{browser:'allow'}}
 const {id}=await c.save({name:'Writer',rules,confirmAutomatic:true})
 const second=await c.save({name:'Reader',rules,confirmAutomatic:true})
 c.pause(false)
 const bridge=c.tabBridge=await startTabBridge(c,0)
 t.after(()=>{bridge.close();fs.rmSync(root,{recursive:true,force:true})})
 const connect=()=>new WebSocket('ws://127.0.0.1:'+bridge.port+'/tab',{origin:'chrome-extension://'+'a'.repeat(32)})
 const pair=async code=>{
  const [key,secret]=code.split('.'),ws=connect(),origin='https://example.org',nonce=randomUUID()
  await once(ws,'open')
  ws.send(JSON.stringify({key,nonce,origin}))
  const [raw]=await once(ws,'message'),challenge=JSON.parse(raw)
  const mac=side=>createHmac('sha256',secret).update([side,key,nonce,challenge.nonce,origin].join('|')).digest('hex')
  a.equal(challenge.proof,mac('desktop'))
  ws.send(JSON.stringify({proof:mac('extension')}))
  const [ready]=await once(ws,'message')
  a.equal(JSON.parse(ready).client,'Writer')
  return ws
 }
 const call=(args,owner=id,workspace=w.id)=>c.call(owner,'browser',{workspace,target:'shared',...args},'test')
 return {c,w,other,id,second,bridge,pair,connect,call}
}
test('shared tabs require a single-use local code and stay scoped to the approved connection and workspace',async t=>{
 const {bridge,pair,connect,id,w,call,other,second,c}=await fixture(t)
 const {code}=bridge.issue(id,w.id)
 const ws=await pair(code)
 const replay=connect()
 await once(replay,'open')
 replay.send(JSON.stringify({key:code.split('.')[0],nonce:randomUUID(),origin:'https://example.org'}))
 await once(replay,'close')
 const {tabs:[{tab,origin}]}=await call({action:'list'})
 a.equal(origin,'https://example.org')
 a.deepEqual(await call({action:'list'},second.id),{tabs:[]})
 a.deepEqual(await call({action:'list'},id,other.id),{tabs:[]})
 await a.rejects(call({action:'inspect',tab},second.id),/shared tab/i)
 await a.rejects(call({action:'navigate',url:'https://wrong.example/',tab}),/origin/i)
 await a.rejects(call({action:'upload',selector:'input',filename:'../x',data:'YQ==',tab}),/filename/i)
 const next=once(ws,'message')
 const value='pc-use-fill-'+randomUUID()
 const result=call({action:'fill',selector:'#q',value,tab})
 const job=JSON.parse((await next)[0])
 a.equal(job.args.action,'fill')
 a.equal(job.args.value,value)
 a.equal(job.args.workspace,undefined)
 ws.send(JSON.stringify({request:job.request,result:{filled:true}}))
 a.deepEqual(await result,{filled:true})
 a.ok(!JSON.stringify(c.data).includes(value))
 const waiting=once(ws,'message'),pending=call({action:'inspect',tab})
 await waiting
 const rejected=a.rejects(pending,/stopped|cancelled/i)
 c.pause(true)
 await rejected
 c.pause(false)
 a.deepEqual(await call({action:'list'}),{tabs:[]})
})
test('web origins cannot open the bridge and stale codes cannot pair',async t=>{
 const {bridge,id,w,connect,c}=await fixture(t)
 const fake=new WebSocket('ws://127.0.0.1:'+bridge.port+'/tab',{origin:'https://evil.example'})
 await once(fake,'error')
 const {code}=bridge.issue(id,w.id)
 c.revoke(id)
 const ws=connect()
 await once(ws,'open')
 ws.send(JSON.stringify({key:code.split('.')[0],nonce:randomUUID(),origin:'https://example.org'}))
 await once(ws,'close')
 a.throws(()=>bridge.issue(id,w.id))
})
test('extension authenticates the desktop and discards a capture if focus changes',async t=>{
 const {bridge,id,w,call,c}=await fixture(t)
 const listeners={}
 const event=name=>({addListener:fn=>listeners[name]=fn})
 const origin='https://example.org',url='chrome-extension://'+'a'.repeat(32)+'/'
 const sender={id:'extension',url:url+'popup.html'}
 const chrome={runtime:{id:sender.id,getURL:p=>url+p,onMessage:event('message')},
  tabs:{get:async()=>({id:7,active:true,url:origin+'/private',windowId:3}),onUpdated:event('update'),onRemoved:event('remove'),onActivated:event('activate'),
   captureVisibleTab:async()=>{listeners.activate({windowId:3,tabId:8});return 'data:image/jpeg;base64,YQ=='}},
  action:{setBadgeText:async()=>{}},scripting:{executeScript:async()=>[{result:{title:'private'}}]}}
 class Socket extends WebSocket{constructor(){super('ws://127.0.0.1:'+bridge.port+'/tab',{origin:url.slice(0,-1)})}}
 require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../extension/background.js'),'utf8'),
 {chrome,WebSocket:Socket,crypto:globalThis.crypto,TextEncoder,URL,setTimeout,clearTimeout,setInterval,clearInterval,pcUsePage(){}})
 const send=msg=>new Promise(resolve=>listeners.message(msg,sender,resolve))
 const share={type:'share',tabId:7,origin,...bridge.issue(id,w.id)}
 a.equal(listeners.message(share,{...sender,url:origin},()=>a.fail()),false)
 a.equal((await send(share)).shared,true)
 const {tabs:[{tab}]}=await call({action:'list'})
 a.equal((await call({tab,action:'inspect'})).title,'private')
 await a.rejects(call({tab,action:'screenshot'}),/focus|active|changed/i)
 listeners.update(7,{url:'https://other.example/'})
 a.equal((await send({type:'status'})).shared,false)
 c.pause(true)
 a.throws(()=>bridge.issue(id,w.id),/paused/i)
})
test('expired codes fail and an approval cannot survive stopping a shared tab',async t=>{
 const {bridge,id,w,connect,pair,call,c}=await fixture(t)
 const now=Date.now
 let stale
 try{
  Date.now=()=>now()-121000
  stale=bridge.issue(id,w.id).code
 }finally{Date.now=now}
 const ws=connect()
 await once(ws,'open')
 ws.send(JSON.stringify({key:stale.split('.')[0],nonce:randomUUID(),origin:'https://example.org'}))
 await once(ws,'close')
 await pair(bridge.issue(id,w.id).code)
 const {tabs:[{tab}]}=await call({action:'list'})
 c.client(id).rules[w.id].browser='ask'
 const {pending}=await call({action:'upload',tab,selector:'#file',filename:'test.txt',data:'cHJpdmF0ZQ=='})
 const [request]=c.pending()
 a.equal(request.details.bytes,7)
 a.equal(request.details.origin,'https://example.org')
 a.ok(!JSON.stringify(request).includes('cHJpdmF0ZQ=='))
 bridge.clear(id)
 a.match((await c.decide(pending,true)).error,/shared tab/i)
})
