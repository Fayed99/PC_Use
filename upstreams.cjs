'use strict'
const {hasCredential}=require('./credential-guard.cjs')
const {randomUUID}=require('node:crypto')
const path=require('node:path')
const z=require('zod')
const key=/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/
const safeName=s=>typeof s==='string'&&key.test(s)&&!Object.hasOwn(Object.prototype,s)&&s!=='prototype'
const id=z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/).refine(safeName)
const value=z.string().max(4096).refine(s=>!s.includes('\0'))
const configSchema=z.discriminatedUnion('type',[
 z.strictObject({id,type:z.literal('stdio'),command:value.refine(s=>path.isAbsolute(s)&&!s.startsWith('\\\\')&&!s.startsWith('//')),args:z.array(value).max(64).default([]),env:z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).refine(safeName),value).optional()}),
 z.strictObject({id,type:z.literal('https'),url:value.refine(s=>s.startsWith('https://')),token:z.string().regex(/^[!-~]{1,4096}$/).optional()})
])
function parseConfig(raw){
 const parsed=configSchema.safeParse(raw)
 if(!parsed.success)return null
 const config=parsed.data
 if(config.type==='https'){
  try{require('./upstream-http.cjs').validateEndpoint(config.url)}catch{return null}
 }else{
  const vars=Object.keys(config.env||{})
  if(/[\r\n]/.test(config.command)||vars.length>64||vars.some(k=>k.length>64))return null
 }
 return config
}
const compound=s=>['$ref','oneOf','anyOf','allOf','not','if','then','else'].some(k=>Object.hasOwn(s,k))
// Project only primitive field types. Never compile schemas or copy upstream instructions.
function discover(raw){
 if(!Array.isArray(raw)||raw.length>64)throw Error('Invalid tool count')
 const tools=new Map(),seen=new Set()
 for(const {name,inputSchema:s} of raw){
  if(!safeName(name))continue
  if(seen.has(name))throw Error('Duplicate tool')
  seen.add(name)
  if(s?.type!=='object'||compound(s))continue
  if(s.properties!==undefined&&(!s.properties||typeof s.properties!=='object'||Array.isArray(s.properties)))continue
  if(s.required!==undefined&&!Array.isArray(s.required))continue
  const fields=Object.entries(s.properties??{}),required=s.required??[]
  if(fields.length>32||!Array.isArray(required)||required.some(k=>!fields.some(([n])=>n===k)))continue
  if(fields.some(([n,f])=>!safeName(n)||!['string','integer','number','boolean'].includes(f?.type)||compound(f)))continue
  tools.set(name,fields.map(([n,f])=>({name:n,type:f.type,required:required.includes(n)})))
 }
 if(!tools.size)throw Error('No compatible tools')
 return tools
}
function validate(fields,input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.getPrototypeOf(input)!==Object.prototype||
    Object.keys(input).some(k=>!fields.some(f=>f.name===k))||Buffer.byteLength(JSON.stringify(input))>8192)throw Error('Invalid tool arguments')
 for(const {name,type,required} of fields){
  if(!Object.hasOwn(input,name)&&!required)continue
  const v=input[name]
  if(typeof v==='string'&&/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(v))throw Error('Direction controls are not allowed in approval previews')
  if(type==='integer'?!Number.isSafeInteger(v):typeof v!==type||(type==='number'&&!Number.isFinite(v)))throw Error('Invalid tool arguments')
 }
 return structuredClone(input)
}
function close(client){if(client)void Promise.resolve(client.close()).catch(()=>{})}
class Upstreams{
 constructor(c){
  this.c=c
  this.rows=new Map()
  this.open=(config,signal)=>require('./upstream-client.cjs').openUpstream(config,signal)
 }
 state(){
  return [...this.rows.values()].map(({config:{id,type},status,tools,grants})=>({id,type,status,
   tools:[...tools].map(([name,fields])=>({name,fields:fields.map(f=>f.name+(f.required?'':'?')+' ('+f.type+')')})),
   grants:Object.fromEntries([...grants].map(([k,v])=>[k,[...v]]))}))
 }
 audit(row,outcome,client='Owner'){
  this.c.log({client,workspace:'MCP servers',op:'MCP server',args:{path:row.config.id}},outcome)
 }
 async connect(raw){
  const config=parseConfig(raw)
  if(this.c.paused||!config||this.rows.size>=8||this.rows.has(raw.id))throw Error('Resume sharing and choose a valid, unique server configuration (maximum 8).')
  const row={config,status:'connecting',grants:new Map(),tools:new Map(),failures:0}
  this.rows.set(raw.id,row)
  try{await this.start(row)}
  catch{
   if(this.rows.get(raw.id)===row){this.rows.delete(raw.id);this.audit(row,'Connection failed')}
   throw Error('Could not connect. Check the server, credentials and compatible tools.')
  }
 }
 async start(row){
  const life=row.life=new AbortController()
  let client
  try{
   client=await this.open(row.config,life.signal)
   life.signal.throwIfAborted()
   const tools=discover(await client.list())
   life.signal.throwIfAborted()
   Object.assign(row,{tools,client,status:'online',failures:0})
   this.audit(row,'Connected')
  }catch(e){life.abort();close(client);throw e}
 }
 cancel(row,id){
  const matches=r=>r.upstream===row.config.id&&(!id||id===r.id)
  for(const r of this.c.active.values())if(matches(r)){r.cancelled=true;r.abort?.abort()}
  for(const map of [this.c.queue,this.c.done])for(const [k,r] of map)if(matches(r)){
   map.delete(k)
   if(map===this.c.queue)this.c.log(r,'Cancelled',false)
  }
  if(id)row.grants.delete(id)
  else row.grants.clear()
 }
 stop(row){
  this.cancel(row)
  row.life.abort()
  close(row.client)
  row.client=null
  row.tools.clear()
 }
 clear(id){
  for(const row of this.rows.values())if(id)this.cancel(row,id)
  else{this.rows.delete(row.config.id);this.stop(row)}
 }
 remove(id){
  const row=this.rows.get(id)
  if(!row)throw Error('Unknown server')
  this.rows.delete(id)
  this.stop(row)
  this.audit(row,'Removed')
 }
 async tick(now=Date.now()){
  await Promise.all([...this.rows.values()].map(async row=>{
   if(row.busy||row.status==='connecting'||row.retry>now)return
   row.busy=true
   try{
    if(row.client)await row.client.ping()
    else await this.start(row)
   }catch{
    if(this.rows.get(row.config.id)!==row)return
    this.stop(row)
    row.status='offline'
    row.retry=now+Math.min(300000,10000*2**row.failures++)
    if(row.failures===1)this.audit(row,'Disconnected')
   }finally{row.busy=false}
  }))
 }
 grant({id,clientId,tools}){
  const row=this.rows.get(id)
  if(!this.c.locations(clientId).length||row?.status!=='online'||!Array.isArray(tools)||tools.length>64||tools.some(n=>!row.tools.has(n)))throw Error('Invalid server or tool selection')
  this.cancel(row,clientId)
  if(tools.length)row.grants.set(clientId,new Set(tools))
  this.audit(row,tools.length?'Enabled '+tools.join(', '):'Disabled',this.c.client(clientId).name)
 }
 enabled(id){return [...this.rows.values()].some(row=>row.grants.has(id))}
 list(id){
  if(!this.c.locations(id).length)return []
  return [...this.rows.values()].flatMap(row=>[...(row.grants.get(id)||[])].map(tool=>({server:row.config.id,tool,fields:row.tools.get(tool)})))
 }
 allowed(id,server,tool){
  const row=this.rows.get(server)
  if(!this.c.locations(id).length||!row?.grants.get(id)?.has(tool))throw Error('External tool unavailable')
  return row
 }
 request(id,channel,{server,tool,input={}}){
  this.c.expire()
  const row=this.allowed(id,server,tool)
  if(this.c.queue.size>=20)throw Error('Approval queue full')
  const pending=randomUUID()
  const r={id,channel,client:this.c.client(id).name,workspace:'External MCP',op:'upstream',upstream:server,tool,
   args:{path:server+'/'+tool},details:validate(row.tools.get(tool),input),expires:Date.now()+120000}
  this.c.queue.set(pending,r)
  this.c.log(r,'Pending')
  return {pending,instruction:'Wait for desktop approval and use approval_result. Never retry automatically.'}
 }
 async run(r){
  const row=this.allowed(r.id,r.upstream,r.tool)
  if(!r.approved||r.cancelled||this.c.active.size>10)throw Error('External request unavailable')
  r.abort=new AbortController()
  try{
   const out=await row.client.call(r.tool,r.details,r.abort.signal)
   this.allowed(r.id,r.upstream,r.tool)
   if(r.cancelled||out.isError)throw Error()
   const text=out.content.filter(item=>item.type==='text').map(item=>item.text).join('\n')
   if(!text||Buffer.byteLength(text)>65536)throw Error()
   if(hasCredential(text))return {untrustedText:'[redacted]'}
   for(const secret of [row.config.token,...Object.values(row.config.env||{})])if(secret&&text.includes(secret))return {untrustedText:'[redacted]'}
   return {untrustedText:text}
  }catch{throw Error('External call failed or returned unsupported content. Check for side effects before retrying.')}
 }
}
module.exports={Upstreams,parseConfig,discover}
