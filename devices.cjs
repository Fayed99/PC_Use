'use strict'
const fs=require('node:fs'),path=require('node:path'),z=require('zod')
const {createHash}=require('node:crypto')
const {McpServer}=require('@modelcontextprotocol/sdk/server/mcp.js')
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js')
const {workspace,helper,runCommand}=require('./src/files/files.cjs')
const {parseRegistry,runPlan}=require('./src/connectivity/device-plan.cjs')
const {health,parsePolicy}=require('./src/connectivity/device-health.cjs')
const {DeviceLink}=require('./src/connectivity/device-link.cjs')
const max=4*1024*1024
const id=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/)
const file=z.string().min(1).max(4096).refine(v=>!/[\\:\x00-\x1f]/.test(v)&&v.split('/').every(p=>p&&p!=='.'&&p!=='..'))
const dir=z.union([file,z.literal('.')])
const task=z.strictObject({device:id,job:id})
const transfer=z.strictObject({from:id,to:id,path:file,destination:file})
const tools={
 devices:['Check paired devices, health, allowed jobs, transfer directions and workflows.',z.strictObject({})],
 device_browse:['List a directory on a paired device.',z.strictObject({device:id,path:dir})],
 device_read:['Read a text file on a paired device.',z.strictObject({device:id,path:file})],
 device_job:['Run an owner-defined job by name. No arguments or shell input.',task],
 device_parallel:['Run up to four approved jobs concurrently on distinct devices.',z.strictObject({tasks:z.array(task).min(1).max(4)})],
 device_transfer:['Copy up to 4 MiB along an approved route to a new file. Cannot overwrite.',transfer],
 device_workflow:['Run an owner-defined sequence of stages. Stops after a failed stage.',z.strictObject({name:id})]
}
function ownerFile(filename){
 if(!path.isAbsolute(filename))throw Error('Use an absolute configuration path.')
 const info=fs.lstatSync(filename)
 if(!info.isFile()||info.size>256*1024)throw Error('Expected a regular settings file up to 256 KiB.')
 if(process.platform!=='win32'&&((info.mode&0o022)||![0,process.getuid()].includes(info.uid)))throw Error('Settings require trusted ownership and no group or public writes.')
 return fs.readFileSync(filename,'utf8')
}
function setStopped(filename,stop){
 ownerFile(filename)
 const flag=filename+'.paused'
 if(stop){
  try{fs.writeFileSync(flag,'PC Use paused\n',{flag:'wx',mode:0o600})}catch(e){if(e.code!=='EEXIST')throw e}
 }else{
  if(ownerFile(flag)!=='PC Use paused\n')throw Error('Unexpected pause marker.')
  fs.unlinkSync(flag)
 }
}
function tool(server,name,description,schema,readOnly,fn){
 server.registerTool(name,{description,inputSchema:schema,annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,openWorldHint:true}},async(args,extra)=>{
  try{return {content:[{type:'text',text:JSON.stringify(await fn(args,extra.signal))}]}}
  catch{return {isError:true,content:[{type:'text',text:'Device unavailable, operation denied or failed. Check the device policy and connection before retrying.'}]}}
 })
}
async function worker(filename,server){
 if(process.env.SSH_ORIGINAL_COMMAND!==undefined&&process.env.SSH_ORIGINAL_COMMAND!=='pc-use-device')throw Error('Invalid SSH invocation')
 const raw=ownerFile(filename),policy=parsePolicy(JSON.parse(raw))
 if(!path.isAbsolute(policy.root))throw Error('Expected a native absolute workspace path.')
 const w=await workspace(policy.root)
 const relative=path.relative(w.root,fs.realpathSync(filename))
 if(!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative))throw Error('Keep device policy outside the workspace.')
 const stop=new AbortController()
 let busy=false,active=0
 function check(){
  stop.signal.throwIfAborted()
  try{
   if(ownerFile(filename)!==raw)throw Error('Policy changed.')
   try{fs.lstatSync(filename+'.paused');throw Error('Device paused.')}catch(e){if(e.code!=='ENOENT')throw e}
  }catch(e){stop.abort();throw e}
 }
 check()
 const timer=setInterval(()=>{try{check()}catch{clearInterval(timer);void server.close();process.stdin.pause()}},250).unref()
 function register(name,fields,readOnly,fn){
  tool(server,name,'Paired device operation',z.strictObject({device:z.literal(policy.id),...fields}),readOnly,async(args,signal)=>{
   check()
   if(active>=4)throw Error('Busy')
   active++
   try{
    const result=await fn(args,AbortSignal.any([stop.signal,signal]))
    check()
    return result
   }finally{active--}
  })
 }
 register('describe',{},true,()=>({id:policy.id,permissions:policy.permissions,jobs:policy.jobs.map(j=>j.name),
  health:policy.permissions.includes('health')?health():undefined}))
 for(const op of policy.permissions){
  if(op==='health')continue
  const fields=op==='upload_binary'?{path:file,base64:z.string().max(5592408).base64()}:{path:op==='browse'?dir:file}
  register(op,fields,op!=='upload_binary',({path,base64})=>helper(w,{op,path,base64,limits:{binaryMB:4,textMB:1}}))
 }
 if(policy.jobs.length)register('job',{job:id},false,async({job},signal)=>{
  const spec=policy.jobs.find(j=>j.name===job)
  if(!spec||busy)throw Error('Job unavailable')
  busy=true
  try{
   const result=await runCommand(w,spec,signal,{workflow:true})
   if(result.exitCode!==0||result.timedOut)throw Error('Job failed')
   return {success:true}
  }finally{busy=false}
 })
 return ()=>{clearInterval(timer);stop.abort()}
}
class Fleet{
 constructor(raw,make=options=>new DeviceLink(options)){
  this.registry=parseRegistry(raw)
  this.stop=new AbortController()
  this.links=new Map(this.registry.devices.map(({id,alias})=>[id,make({alias,config:this.registry.config})]))
  this.active=0
  this.disabled=new Set()
  this.status=this.registry.devices.map(({id})=>({id,online:null}))
 }
 async disconnect(id){
  const link=this.links.get(id)
  if(!link)throw Error('Unknown device')
  this.disabled.add(id)
  this.status=this.status.map(row=>row.id===id?{id,online:false,disconnected:true}:row)
  await link.close()
 }
 monitor(changed=()=>{}){
  const poll=async()=>{
   if(this.stop.signal.aborted)return
   try{await this.list(this.stop.signal);changed()}catch{}
   if(!this.stop.signal.aborted)this.timer=setTimeout(poll,30000).unref()
  }
  void poll()
 }
 async close(){
  this.stop.abort()
  clearTimeout(this.timer)
  await Promise.allSettled([...this.links.values()].map(link=>link.close()))
 }
 async send(device,op,args,signal){
  signal.throwIfAborted()
  const link=this.links.get(device)
  if(!link||this.disabled.has(device))throw Error('Unknown device')
  const out=await link.call(op,{...args,device},signal)
  signal.throwIfAborted()
  return out
 }
 async list(signal){
  const ids=[...this.links.keys()],devices=[]
  for(let i=0;i<ids.length;i+=4){
   devices.push(...await Promise.all(ids.slice(i,i+4).map(async device=>{
    try{
     const info=await this.send(device,'describe',{},signal)
     if(info.id!==device)throw Error()
     return {id:device,online:true,health:info.health,permissions:info.permissions,jobs:info.jobs}
    }catch{return {id:device,online:false,disconnected:this.disabled.has(device)}}
   })))
   signal.throwIfAborted()
  }
  this.status=devices.map(({id,online})=>this.disabled.has(id)?{id,online:false,disconnected:true}:{id,online})
  return {devices,transfers:this.registry.transfers,workflows:this.registry.workflows.map(w=>w.name)}
 }
 async copy({from,to,path,destination},signal){
  if(!this.registry.transfers.some(r=>r.from===from&&r.to===to))throw Error('Transfer direction denied')
  const part=await this.send(from,'read_binary',{path},signal)
  if(!part.eof||part.offset!==0||part.size>max||typeof part.base64!=='string'||part.base64.length>5592408)throw Error('Incomplete transfer')
  const bytes=Buffer.from(part.base64,'base64')
  if(bytes.length!==part.size||bytes.toString('base64')!==part.base64||createHash('sha256').update(bytes).digest('hex')!==part.sha256)throw Error('Invalid file')
  const out=await this.send(to,'upload_binary',{path:destination,base64:part.base64},signal)
  if(!out.created||out.bytes!==bytes.length)throw Error('Transfer unconfirmed')
  return {created:true,bytes:bytes.length,sha256:part.sha256}
 }
 async job({device,job},signal){
  const out=await this.send(device,'job',{job},signal)
  if(out.success!==true)throw Error('Job unsuccessful')
  return {device,job,success:true}
 }
 async call(name,input,requestSignal){
  const signal=requestSignal?AbortSignal.any([this.stop.signal,requestSignal]):this.stop.signal
  signal.throwIfAborted()
  if(this.active>=4||!Object.hasOwn(tools,name))throw Error('Unavailable')
  const args=tools[name][1].parse(input)
  this.active++
  try{
   switch(name){
    case 'devices':return await this.list(signal)
    case 'device_browse':case 'device_read':return await this.send(args.device,name.slice(7),{path:args.path},signal)
    case 'device_transfer':return await this.copy(args,signal)
    case 'device_job':return await this.job(args,signal)
    case 'device_parallel':
     if(new Set(args.tasks.map(t=>t.device)).size!==args.tasks.length||args.tasks.some(t=>!this.links.has(t.device)))throw Error('Use distinct registered devices')
     return await runPlan({stages:[args.tasks]},t=>this.job(t,signal),signal)
    case 'device_workflow':{
     const plan=this.registry.workflows.find(w=>w.name===args.name)
     if(!plan)throw Error('Unknown workflow')
     return await runPlan(plan,t=>t.kind==='job'?this.job(t,signal):this.copy(t,signal),signal)
    }
   }
  }finally{this.active--}
 }
}
function registerFleet(server,invoke){
 for(const [name,[description,schema]] of Object.entries(tools))tool(server,name,description,schema,['devices','device_browse','device_read'].includes(name),(args,signal)=>invoke(name,args,signal))
}
function loadRegistry(filename){
 const registry=parseRegistry(JSON.parse(ownerFile(filename)))
 ownerFile(registry.config)
 return registry
}
async function main([mode,filename,...rest]){
 if(!filename||rest.length||!['serve','coordinate','stop','resume'].includes(mode))throw Error('Usage: node devices.cjs serve|coordinate|stop|resume /absolute/owner-file.json')
 if(mode==='stop'||mode==='resume')return setStopped(filename,mode==='stop')
 const server=new McpServer({name:'PC Use '+mode,version:require('./package.json').version})
 let close
 if(mode==='serve')close=await worker(filename,server)
 else{
  const fleet=new Fleet(loadRegistry(filename))
  registerFleet(server,(...args)=>fleet.call(...args))
  fleet.monitor()
  close=()=>fleet.close()
 }
 const end=()=>{void close();void server.close();process.stdin.pause()}
 process.stdin.once('end',end)
 process.once('SIGTERM',end)
 process.once('SIGINT',end)
 await server.connect(new StdioServerTransport())
}
if(require.main===module)main(process.argv.slice(2)).catch(()=>{console.error('PC Use device service unavailable. Check mode, settings, permissions, pause marker and file helper.');process.exitCode=1})
module.exports={Fleet,registerFleet,loadRegistry,setStopped}
