const http=require('node:http')
const {spawn}=require('node:child_process')
const {setTimeout:delay}=require('node:timers/promises')
const {createInterface}=require('node:readline')
const {createService}=require('./server.cjs')

// Never send a credential to test a route. Check the actual public challenge,
// discovery documents and an instance marker before offering a pairing code.
async function verify(origin,marker,signal,request=fetch){
 const get=path=>request(origin+path,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])})
 const mcp=await get('/mcp')
 await mcp.body?.cancel()
 const metadata='/.well-known/oauth-protected-resource/mcp'
 if(mcp.status!==401||!mcp.headers.get('www-authenticate')?.includes(`resource_metadata="${origin+metadata}"`)||
    (marker&&mcp.headers.get('x-pc-use-instance')!==marker))throw Error('MCP address does not match this app.')
 const [resource,issuer]=await Promise.all([metadata,'/.well-known/oauth-authorization-server'].map(async path=>{
  const response=await get(path)
  if(!response.ok)throw Error('Discovery unavailable')
  return response.json()
 }))
 if(resource.resource!==origin+'/mcp'||!resource.authorization_servers?.includes(origin+'/')||
    issuer.issuer!==origin+'/'||issuer.authorization_endpoint!==origin+'/authorize'||
    issuer.registration_endpoint!==origin+'/register'||issuer.token_endpoint!==origin+'/token')throw Error('OAuth settings do not match.')
}

function quickURL(child,signal){
 return new Promise((resolve,reject)=>{
  const lines=createInterface({input:child.stderr})
  const abort=()=>reject(signal.reason)
  signal.addEventListener('abort',abort,{once:true})
  lines.on('line',line=>{
   const match=line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|$)/)
   if(!match)return
   signal.removeEventListener('abort',abort)
   lines.removeAllListeners('line')
   resolve(match[0])
  })
 })
}

// Check publication before the first OS lookup: some resolvers cache a
// negative answer for minutes. HTTPS verification still uses the OS resolver.
async function published(origin,signal){
 const url='https://cloudflare-dns.com/dns-query?name='+new URL(origin).hostname+'&type=A'
 for(let i=0;i<30;i++){
  signal.throwIfAborted()
  try{
   const r=await fetch(url,{headers:{accept:'application/dns-json'},redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(4000)])})
   if(!r.ok|| (await r.json()).Answer?.some(x=>x.type===1))return
  }catch{return}
  await delay(2000,undefined,{signal})
 }
}

class QuickTunnel {
 constructor(control,binary,notify,{launch=spawn,probe=verify,dns=published}={}){
  this.control=control
  this.binary=binary
  this.notify=notify
  this.launch=launch
  this.probe=probe
  this.dns=dns
  this.state={phase:'off'}
 }
 update(phase,detail=''){
  this.state={phase,detail,origin:phase==='ready'?this.session.service.origin:''}
  this.notify()
 }
 stop(message=''){
  const s=this.session
  this.session=null
  if(s){
   s.cancel.abort(Error(message||'Web setup canceled.'))
   if(s.service){
    s.service.reset()
    this.control.clear(null,s.service.marker)
    this.control.notify()
   }
   s.listener.close()
   s.listener.closeAllConnections()
   if(s.child?.pid&&s.child.exitCode===null){
    s.child.kill()
    setTimeout(()=>{if(s.child.exitCode===null&&!s.child.signalCode)s.child.kill('SIGKILL')},2500).unref()
   }
  }
  this.update(message?'error':'off',message)
 }
 async pair(id){
  this.control.client(id)
  if(this.state.phase==='ready'){
   const s=this.session
   try{await this.probe(s.service.origin,s.service.marker,s.cancel.signal)}
   catch{
    if(this.session===s)this.stop('The web link stopped responding. Start a new link.')
    throw Error('The web link is offline. Try again.')
   }
   if(this.session!==s)throw Error('Web setup canceled.')
   return this.issue(s,id)
  }
  if(this.session)throw Error('Web setup is already running.')
  // The tunnel gets a separate, random loopback port and a separate token
  // store. Stopping it cannot affect a local connection or an external proxy.
  const s={cancel:new AbortController()}
  this.session=s
  const signal=AbortSignal.any([s.cancel.signal,AbortSignal.timeout(150000)])
  const listener=s.listener=http.createServer({requestTimeout:20000,headersTimeout:10000},(req,res)=>{
   if(!s.service||this.session!==s){res.writeHead(503).end();return}
   s.service.app(req,res)
  })
  listener.maxConnections=64
  const fail=message=>{if(this.session===s)this.stop(message)}
  this.update('starting','Starting Cloudflare…')
  try{
   await new Promise((ok,no)=>{
    listener.once('error',no)
    listener.listen({host:'127.0.0.1',port:0,signal:s.cancel.signal},ok)
    s.cancel.signal.addEventListener('abort',()=>no(s.cancel.signal.reason),{once:true})
   })
   signal.throwIfAborted()
   const port=listener.address().port
   const env={}
   for(const key of ['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG','SSL_CERT_FILE','SSL_CERT_DIR'])if(process.env[key])env[key]=process.env[key]
   const child=s.child=this.launch(this.binary,['tunnel','--no-autoupdate','--metrics','127.0.0.1:0','--protocol','http2','--url',`http://127.0.0.1:${port}`],
    {env,windowsHide:true,stdio:['ignore','ignore','pipe']})
   child.once('error',()=>fail('Cannot start Cloudflare. Reinstall PC Use or use a local connection.'))
   child.once('exit',()=>fail('Cloudflare stopped. Check your network and try again.'))
   const origin=await quickURL(child,signal)
   signal.throwIfAborted()
   s.service=createService(this.control,port,{origin})
   this.update('checking','Waiting for Cloudflare to publish your address. This can take a minute…')
   await this.dns(origin,signal)
   signal.throwIfAborted()
   this.update('checking','Checking the public address and OAuth settings…')
   for(;;){
    signal.throwIfAborted()
    try{await this.probe(origin,s.service.marker,signal);break}
    catch{await delay(1500,undefined,{signal})}
   }
   signal.throwIfAborted()
   const result=this.issue(s,id)
   this.update('ready')
   return result
  }catch(err){
   const message=signal.aborted?signal.reason?.message:'Could not start the web link. Check your connection and try again.'
   const detail=signal.reason?.name==='TimeoutError'?'Cloudflare did not become reachable. Check your network and try again.':message
   fail(detail)
   throw Error(detail,{cause:err})
  }
 }
 issue(s,id){
  return {address:s.service.origin+'/mcp',secret:s.service.pair(id)}
 }
}
module.exports={QuickTunnel,verify}
