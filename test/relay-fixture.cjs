'use strict'
const http=require('node:http'),{once}=require('node:events')
const WebSocket=require('ws')
const fs=require('node:fs'),tls=require('node:tls'),path=require('node:path'),os=require('node:os')
const {randomBytes}=require('node:crypto')
const {createRelay}=require('../src/connectivity/relay-server.cjs')
const {RelayLink}=require('../src/connectivity/relay-link.cjs')
const {start}=require('../src/connectivity/server.cjs')
const {verify}=require('../src/connectivity/tunnel.cjs')

// Local sockets stand in for the public TLS terminator. Keep production DNS and TLS checks intact.
module.exports=async function fixture(c,t){
 const origin='https://pc.example.org',host=new URL(origin).host,token=randomBytes(32).toString('base64url')
 const relay=createRelay({origin,token})
 relay.listen(0,'127.0.0.1')
 await once(relay,'listening')
 const port=relay.address().port
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pc-relay-tls-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 require('node:child_process').execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-days','1','-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host,'-keyout','key','-out','cert'],{cwd:dir,stdio:'ignore'})
 const cert=fs.readFileSync(path.join(dir,'cert'))
 let desktopSocket
 relay.once('upgrade',(_req,socket)=>{desktopSocket=socket})
 const edge=tls.createServer({cert,key:fs.readFileSync(path.join(dir,'key'))},socket=>relay.emit('connection',socket))
 edge.listen(0,'127.0.0.1')
 await once(edge,'listening')
 const service=await start(c,0,{origin})
 const link=new RelayLink(()=>{},()=>new WebSocket('wss://127.0.0.1:'+edge.address().port+'/_pcuse/connect',{ca:cert,servername:host,headers:{host,authorization:'Bearer '+token}}))
 const close=async()=>{
  link.stop()
  edge.close()
  relay.close()
  relay.closeAllConnections()
  await service.close()
 }
 t.after(close)
 link.connect({origin,token},service)
 await once(link.session.socket,'open',{signal:AbortSignal.timeout(4000)})
 const request=async(url,init)=>{
  if(String(url).startsWith(service.local+'/'))return fetch(url,init)
  const r=new Request(url,init)
  const u=new URL(r.url)
  if(u.origin!==origin)throw Error('Unexpected destination')
  const body=Buffer.from(await r.arrayBuffer())
  return new Promise((resolve,reject)=>{
   const req=http.request({hostname:'127.0.0.1',port,path:u.pathname+u.search,method:r.method,signal:r.signal,
    headers:{...Object.fromEntries(r.headers),host,'content-length':body.length}},res=>{
     const chunks=[]
     res.on('data',chunk=>chunks.push(chunk))
     res.on('error',reject)
     res.on('end',()=>resolve(new Response(res.statusCode===204?null:Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})))
    })
   req.on('error',reject)
   req.end(body)
  })
 }
 await verify(origin,service.marker,AbortSignal.timeout(5000),request)
 return {...service,fetch:request,link,waitForDisconnect:()=>once(desktopSocket,'close',{signal:AbortSignal.timeout(4000)})}
}
