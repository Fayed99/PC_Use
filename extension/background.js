'use strict'
if(typeof importScripts==='function')importScripts('page.js')
const api=globalThis.browser||globalThis.chrome
let current,revision=0
function status(){
 const s=current
 return s?.ready?{shared:true,origin:s.origin,client:s.client,expiresAt:s.expiresAt}:{shared:false}
}
function stop(s){
 if(!s||s!==current)return
 current=null
 clearInterval(s.ping)
 clearTimeout(s.timeout)
 s.socket.close()
 api.action.setBadgeText({tabId:s.tabId,text:''}).catch(()=>{})
 s.reply?.({shared:false,error:'Check that PC Use is running and the code is still valid.'})
}
function matches(url,origin){
 try{
  const u=new URL(url)
  return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&u.origin===origin
 }catch{return false}
}
async function verify(s){
 const tab=await api.tabs.get(s.tabId)
 if(current!==s||tab.incognito||tab.pendingUrl||!matches(tab.url,s.origin)||Date.now()>=s.expiresAt){
  stop(s)
  throw Error('Tab unavailable or site changed.')
 }
 return tab
}
async function execute(s,args){
 const tab=await verify(s)
 if(args.action==='screenshot'){
  if(!tab.active)throw Error('Bring the shared tab to the foreground first.')
  const before=revision
  const options={format:'jpeg',quality:80}
  const image=api.tabs.captureTab?await api.tabs.captureTab(s.tabId,options):await api.tabs.captureVisibleTab(tab.windowId,options)
  const after=await verify(s)
  if(!after.active||after.windowId!==tab.windowId||revision!==before)throw Error('Tab changed during capture.')
  if(!image.startsWith('data:image/jpeg;base64,')||image.length>5800000)throw Error('Capture unavailable or too large.')
  return {mimeType:'image/jpeg',base64:image.split(',')[1]}
 }
 const func=args.action==='navigate'?function(origin,{url}){
  const u=new URL(url)
  if(location.origin!==origin||u.origin!==origin||!['https:','http:'].includes(u.protocol)||u.username||u.password)throw Error('Origin changed.')
  location.assign(url)
  return {navigating:true}
 }:pcUsePage
 const [frame]=await api.scripting.executeScript({target:{tabId:s.tabId},func,args:[s.origin,args]})
 if(frame?.result==null||frame.error)throw Error('Page action unavailable or blocked.')
 return frame.result
}
async function share({code,tabId,origin},reply){
 if(current||!Number.isInteger(tabId)||!/^[-a-f0-9]{36}\.[A-Za-z0-9_-]{43}$/.test(code))throw Error('Stop existing sharing or use a new code.')
 const [key,secret]=code.split('.'),nonce=crypto.randomUUID()
 const socket=new WebSocket('ws://127.0.0.1:47664/tab')
 const s=current={socket,tabId,origin,reply,expiresAt:Date.now()+10000}
 s.timeout=setTimeout(()=>stop(s),10000)
 socket.onclose=socket.onerror=()=>stop(s)
 socket.onopen=async()=>{
  try{await verify(s);socket.send(JSON.stringify({key,nonce,origin}))}catch{stop(s)}
 }
 socket.onmessage=async({data})=>{
  try{
   if(current!==s)return
   const msg=JSON.parse(data)
   if(!s.authenticated){
    if(s.verifying||!/^[-a-f0-9]{36}$/.test(msg.nonce))throw Error()
    s.verifying=true
    const enc=new TextEncoder()
    const k=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
    const mac=async side=>{
     const bytes=await crypto.subtle.sign('HMAC',k,enc.encode([side,key,nonce,msg.nonce,origin].join('|')))
     return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    }
    if(msg.proof!==await mac('desktop'))throw Error()
    await verify(s)
    s.authenticated=true
    socket.send(JSON.stringify({proof:await mac('extension')}))
   }else if(!s.ready){
    if(msg.type!=='ready'||!Number.isFinite(msg.expiresAt))throw Error()
    s.expiresAt=Math.min(Date.now()+3600000,msg.expiresAt)
    await verify(s)
    clearTimeout(s.timeout)
    s.timeout=setTimeout(()=>stop(s),s.expiresAt-Date.now())
    s.ping=setInterval(()=>{if(socket.readyState===1)socket.send('{"type":"ping"}')},15000)
    s.ready=true
    api.action.setBadgeText({tabId,text:'ON'}).catch(()=>{})
    reply(status())
    s.reply=null
   }else if(msg.request){
    const response={request:msg.request}
    try{response.result=await execute(s,msg.args)}
    catch(e){response.error=e.message||'Action failed.'}
    if(current===s)socket.send(JSON.stringify(response))
   }
  }catch{stop(s)}
 }
}
api.runtime.onMessage.addListener((msg,sender,reply)=>{
 if(sender.id!==api.runtime.id||sender.url!==api.runtime.getURL('popup.html'))return false
 if(msg.type==='share')share(msg,reply).catch(e=>reply({...status(),error:e.message}))
 else{
  if(msg.type==='stop')stop(current)
  reply(status())
 }
 return true
})
api.tabs.onRemoved.addListener(id=>{if(current?.tabId===id)stop(current)})
api.tabs.onActivated.addListener(()=>revision++)
api.tabs.onUpdated.addListener((id,change)=>{
 if(current?.tabId!==id)return
 if(change.status||change.url)revision++
 if(change.discarded||change.url&&!matches(change.url,current.origin))stop(current)
 else if(change.status){const s=current;verify(s).catch(()=>stop(s))}
})
