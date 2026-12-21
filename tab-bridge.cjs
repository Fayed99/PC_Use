'use strict'
const {WebSocketServer}=require('ws')
const {randomUUID,randomBytes,createHmac,timingSafeEqual}=require('node:crypto')
const {once}=require('node:events')
const limit=4*1024*1024
const actions=new Set(['inspect','click','fill','submit','network','screenshot','upload','download','navigate'])
const isExtension=s=>/^(chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[a-f0-9-]{36})$/i.test(s)
function checkOrigin(origin){
 const u=new URL(origin)
 if(!['http:','https:'].includes(u.protocol)||u.origin!==origin)throw Error('Use an HTTP or HTTPS site.')
}
function command(args,origin){
 const {action,selector,value,filename,data,url}=args
 if(!actions.has(action))throw Error('This action is unavailable on a shared tab.')
 const job={action}
 if(action==='navigate'){
  const u=new URL(url)
  if(u.origin!==origin||u.username||u.password||!['http:','https:'].includes(u.protocol))throw Error('Navigation must stay on the approved origin.')
  job.url=u.href
 }
 if(['click','submit','fill','upload','download'].includes(action)&&!selector)throw Error('Select a page element first.')
 if(selector)job.selector=selector
 if(action==='fill')job.value=value
 if(action==='upload'){
  if(typeof filename!=='string'||!filename||filename.length>200||/[\\/:\x00-\x1f]/.test(filename)||/^\.{1,2}$/.test(filename))throw Error('Use a filename without a path.')
  if(typeof data!=='string'||data.length>Math.ceil(limit/3)*4||Buffer.byteLength(data,'base64')>limit||Buffer.from(data,'base64').toString('base64')!==data)throw Error('Upload must be base64 up to 4 MiB.')
  Object.assign(job,{data,filename})
 }
 return job
}
async function startTabBridge(control,port=47664){
 const codes=new Map(),tabs=new Map()
 const server=new WebSocketServer({host:'127.0.0.1',port,path:'/tab',perMessageDeflate:false,maxPayload:6*1024*1024,
  verifyClient:({origin,req})=>server.clients.size<16&&isExtension(origin)&&req.headers.host==='127.0.0.1:'+server.address().port&&!req.headers.forwarded&&!req.headers['x-forwarded-for']})
 await once(server,'listening')
 const changed=()=>control.notify()
 function permitted(id,workspace){
  if(control.paused)throw Error('Sharing paused. Resume sharing first.')
  const c=control.client(id)
  if(c.expiresAt&&c.expiresAt<=Date.now()||!['ask','allow'].includes(c.rules[workspace]?.browser))throw Error('Browser access is off or expired.')
  return c
 }
 function end(s){
  if(!tabs.delete(s.tab))return
  s.pending?.fail(Error('Tab sharing stopped.'))
  s.ws.terminate()
  changed()
 }
 function clear(id,channel){
  for(const [key,p] of codes)if(!id||p.id===id)codes.delete(key)
  for(const s of tabs.values())if((!id||s.id===id)&&(!channel||s.channel===channel||s.channel?.startsWith(channel+':')))end(s)
 }
 function issue(id,workspace){
  permitted(id,workspace)
  clear(id)
  const key=randomUUID(),secret=randomBytes(32).toString('base64url'),expiresAt=Date.now()+120000
  codes.set(key,{id,workspace,secret,expiresAt})
  return {code:key+'.'+secret,expiresAt}
 }
 server.on('connection',ws=>{
  let session,challenge
  const timeout=setTimeout(()=>ws.terminate(),10000)
  ws.on('error',()=>ws.terminate())
  ws.on('close',()=>{clearTimeout(timeout);if(session)end(session)})
  ws.on('message',(raw,binary)=>{
   try{
    if(binary||(!session&&raw.length>2048))throw Error()
    const msg=JSON.parse(raw.toString())
    if(session){
     if(msg.type==='ping'){session.lastSeen=Date.now();ws.send('{"type":"pong"}');return}
     if(msg.request!==session.pending?.key||!session.pending)throw Error()
     if(session.expiresAt<=Date.now())throw Error()
     if(msg.error)session.pending.fail(Error(String(msg.error).slice(0,250)))
     else session.pending.done(msg.result)
     return
    }
    if(!challenge){
     const {key,nonce,origin}=msg,p=codes.get(key)
     if(!p||p.expiresAt<=Date.now()||!/^[-0-9a-f]{36}$/i.test(nonce))throw Error()
     checkOrigin(origin)
     const salt=randomUUID()
     const mac=side=>createHmac('sha256',p.secret).update([side,key,nonce,salt,origin].join('|')).digest('hex')
     challenge={key,origin,proof:mac('extension')}
     ws.send(JSON.stringify({nonce:salt,proof:mac('desktop')}))
     return
    }
    const {key,origin,proof}=challenge,p=codes.get(key)
    if(!p||p.expiresAt<=Date.now()||typeof msg.proof!=='string'||!/^[a-f0-9]{64}$/.test(msg.proof)||!timingSafeEqual(Buffer.from(proof),Buffer.from(msg.proof)))throw Error()
    codes.delete(key)
    const client=permitted(p.id,p.workspace)
    clearTimeout(timeout)
    session={lastSeen:Date.now(),id:p.id,workspace:p.workspace,ws,origin,tab:randomUUID(),expiresAt:Math.min(Date.now()+3600000,client.expiresAt||Infinity)}
    tabs.set(session.tab,session)
    ws.send(JSON.stringify({type:'ready',client:client.name,expiresAt:session.expiresAt}))
    changed()
   }catch{ws.terminate()}
  })
 })
 function check(r){
  const s=tabs.get(r.args.tab)
  if(!s||s.id!==r.id||s.workspace!==r.w.id||s.expiresAt<=Date.now()||s.channel&&s.channel!==r.channel)throw Error('No matching shared tab. Share the tab again in PC Use.')
  const job=command(r.args,s.origin)
  r.sharedOrigin=s.origin
  return {s,job}
 }
 function run(r){
  if(r.args.action==='list'){
   const available=[...tabs.values()].filter(s=>s.id===r.id&&s.workspace===r.w.id&&s.expiresAt>Date.now()&&(!s.channel||s.channel===r.channel))
   for(const s of available)s.channel=r.channel
   return {tabs:available.map(({origin,tab})=>({origin,tab}))}
  }
  const {s,job}=check(r)
  if(s.pending)throw Error('Shared tab busy.')
  s.channel=r.channel
  return new Promise((resolve,reject)=>{
   const request=randomUUID()
   const timer=setTimeout(()=>end(s),20000)
   function finish(fn,value){
    clearTimeout(timer)
    s.pending=null
    fn(value)
   }
   s.pending={key:request,done:v=>finish(resolve,v),fail:e=>finish(reject,e)}
   s.ws.send(JSON.stringify({request,args:job}),err=>{if(err)end(s)})
  })
 }
 const timer=setInterval(()=>{
  for(const [key,p] of codes)if(p.expiresAt<=Date.now())codes.delete(key)
  for(const s of tabs.values())if(s.expiresAt<=Date.now()||Date.now()-s.lastSeen>60000)end(s)
 },1000).unref()
 const status=()=>[...tabs.values()].map(({id,workspace,origin,expiresAt})=>({id,workspace,origin,expiresAt}))
 return {port:server.address().port,issue,clear,check,run,status,close(){
  clearInterval(timer);clear();for(const ws of server.clients)ws.terminate();server.close()
 }}
}
module.exports={startTabBridge}
