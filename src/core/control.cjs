const {redact,requireClean}=require('./credential-guard.cjs')
const {workspace,helper,runCommand,available}=require('../files/files.cjs')
const {randomUUID}=require('node:crypto')
const path=require('node:path')
const {createTwoFilesPatch}=require('diff')
const {normalizeSandbox,validateInvocation}=require('../execution/sandbox-policy.cjs')
const {Tasks}=require('../execution/tasks.cjs')
const {normalizeApps,authorizeInput}=require('../desktop/app-access.cjs')
const {desktopCommand}=require('../desktop/launch.cjs')
const {auditInput}=require('../desktop/input.cjs')
const {ScreenCaptureSessions}=require('../desktop/capture-session.cjs')
const terminalOps=['terminal_start','terminal_input','terminal_read','terminal_list','terminal_cancel']
const scopeOf=r=>({id:r.id,channel:r.channel,workspace:r.args.workspace})
const operations=['find_files','semantic_search','snapshot','input','schedule','compress_zip','extract_zip','upload_binary','desktop','metadata','duplicates','terminal_start','browser','browse','search','read','read_image','read_binary','extract_document','create','write','modify','copy_file','move_file','rename_file','delete','execute_command']
const changes=['write','modify','delete']
const sensitiveTools=['input','schedule','compress_zip','extract_zip','upload_binary','desktop','execute_command','terminal_start','browser']
const defaultLimits={textMB:1,imageMB:10,binaryMB:4,docMB:20,copyMB:4096}
function normalizeLimits(raw){
 const r=raw&&typeof raw==='object'?raw:{}
 const clamp=(v,def,min,max)=>{
  if(v===undefined||v===null||v==='')return def
  const n=Math.floor(Number(v))
  if(!Number.isFinite(n))return def
  return Math.max(min,Math.min(max,n))
 }
 return {
  textMB:clamp(r.textMB,defaultLimits.textMB,1,64),
  imageMB:clamp(r.imageMB,defaultLimits.imageMB,1,100),
  binaryMB:clamp(r.binaryMB,defaultLimits.binaryMB,1,50),
  docMB:clamp(r.docMB,defaultLimits.docMB,1,200),
  copyMB:clamp(r.copyMB,defaultLimits.copyMB,0,1048576)
 }
}
function label(s){if(typeof s!=='string'||!s.trim()||s.length>64)throw Error('Choose a name up to 64 characters.');requireClean(s);return s.trim()}
function overlap(a,b){const r=path.relative(a.normalize().toLowerCase(),b.normalize().toLowerCase());return !r||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r))}
const hasEnabledInput=rules=>Object.values(rules||{}).some(rule=>rule&&(rule.input==='ask'||rule.input==='allow'))
function syncInputReview(client){
 if(client.inputReviewed!==true&&hasEnabledInput(client.rules))client.inputReview=true
 else delete client.inputReview
}
function cleanAudit(entry){
 for(const key of ['client','workspace','path','op','outcome','inputDetail']){
  if(typeof entry[key]==='string')entry[key]=redact(entry[key])
 }
 if(entry.plugin)entry.plugin={id:redact(entry.plugin.id),tool:redact(entry.plugin.tool)}
 return entry
}
// The bounded request maps are the source of truth, including after scoped revocation.
function full(map,id,limit){
 if(map.size>=limit)return true
 let count=0
 for(const row of map.values())if(row.id===id&&++count>=limit/2)return true
 return false
}
// Estimate retained plain-data results without allocating a second large JSON string.
const resultBudget=288*1024*1024
function resultSize(value,depth=0){
 if(typeof value==='string')return 32+2*value.length
 if(!value||typeof value!=='object')return 16
 if(depth>=64)return Infinity
 if(ArrayBuffer.isView(value))return 64+value.byteLength
 let bytes=64
 for(const key in value)if(Object.hasOwn(value,key)){
  bytes+=32+2*key.length+resultSize(value[key],depth+1)
  if(bytes>resultBudget)break
 }
 return bytes
}
class Control{
 constructor(data,notify=()=>{},trash){
 this.data=data||{folders:[],clients:[],log:[],origin:''}
 this.desktopInput=()=>{throw Error('Desktop input unavailable in this host.')}
 this.notify=notify;this.trash=trash;this.paused=true;this.queue=new Map();this.done=new Map()
 for(const client of this.data.clients)syncInputReview(client)
 // An interrupted dispatch may have reached the OS before the app exited.
 const resolved=new Set()
 for(const entry of this.data.log){
  cleanAudit(entry)
  if(!entry.inputDetail){
   if(entry.requestId){
    if(entry.outcome!=='Pending')resolved.add(entry.requestId)
    else if(!resolved.has(entry.requestId))entry.outcome='Cancelled'
   }
   continue
  }
  if(entry.outcome==='Started')entry.outcome='Outcome unknown'
  if(entry.outcome==='Pending')entry.outcome='Cancelled'
 }
 this.upstreams=new (require('../integrations/upstreams.cjs').Upstreams)(this)
 this.skills=new (require('../integrations/skill-access.cjs').SkillAccess)(this)
 this.plugins=new (require('../integrations/plugin-access.cjs').PluginAccess)(this)
 this.trust=new Map()
 this.deviceGrants=new Map()
 this.searchCache=new (require('../files/search-cache.cjs').SearchCache)()
 this.snapshots=new Map()
 this.automations=new (require('../automation/automation.cjs').Automations)({request:(scope,command,cwd)=>this.call(scope.id,'execute_command',{workspace:scope.workspace,command,cwd},scope.channel,true)})
 this.workflows=new (require('../automation/workflows.cjs').Workflows)(this)
 this.screenCapture=new ScreenCaptureSessions({onChange:()=>this.onCaptureChange?.()})
 this.backups=[];this.tasks=new Tasks();this.tail=Promise.resolve();this.active=new Map();this.epoch=0
 }
 async add(root,name){
 const folder=await workspace(root,name?label(name):null)
 if(this.data.folders.some(w=>w.identity===folder.identity))throw Error('That folder is already available.')
 this.data.folders.push(folder);this.notify();return folder
 }
 async save({id,name,rules,whole=false,confirmed,confirmAutomatic,inputApps,confirmGlobalInput,sandbox},volumes=[]){
 const stamp=this.epoch
 if(whole&&confirmed!==true)throw Error('Confirm whole computer access first.')
 const old=this.data.clients.find(c=>c.id===id)
 if(id&&!old)throw Error('Connection no longer exists.')
  const next={expiresAt:old?.expiresAt,id:id||randomUUID(),name:label(name),rules:{},whole,volumes:[],last:old?.last,inputReviewed:true}
 next.sandbox=normalizeSandbox(sandbox===undefined?old?.sandbox:sandbox)
 if(whole&&next.sandbox.mode!=='native')throw Error('Choose a folder for isolated execution.')
 next.inputApps=normalizeApps(inputApps===undefined?(old?.inputApps??null):inputApps)
 if(old?.inputApps!=null&&next.inputApps===null&&confirmGlobalInput!==true)throw Error('Confirm switching to system-wide input first.')
  if(this.data.clients.some(c=>c.id!==next.id&&c.name.toLowerCase()===next.name.toLowerCase()))throw Error('That connection already exists. Use Connections → Edit access to change it.')
 const folders=whole?volumes:this.data.folders.filter(w=>Object.hasOwn(rules,w.id))
 if(!folders.length||(!whole&&folders.length!==Object.keys(rules).length))throw Error('Select available folders again.')
 if(!(await Promise.all(folders.map(available))).every(Boolean))throw Error('Location unavailable. Select it again.')
 if(stamp!==this.epoch)throw Error('Settings changed. Review again.')
 for(const [index,w] of folders.entries()){
 if(!whole&&folders.slice(0,index).some(v=>overlap(v.root,w.root)||overlap(w.root,v.root)))throw Error('Choose a parent folder or its subfolder, not both.')
 if(whole)next.volumes.push(w)
 const rule=rules[whole?'all':w.id]||{}
 next.rules[w.id]=Object.fromEntries(operations.map(op=>{
  const v=rule[op]
  if(sensitiveTools.includes(op)&&confirmAutomatic!==true)return [op,v==='ask'||v==='allow'?'ask':'off']
  return [op,['allow','ask'].includes(v)?v:'off']
 }))
 }
 if(old?.inputReview&&hasEnabledInput(next.rules))throw Error('Review keyboard and mouse control before enabling input.')
  this.clear(next.id)
 for(const w of folders)for(const op of sensitiveTools){
  if(next.rules[w.id][op]==='allow'&&old?.rules[w.id]?.[op]!=='allow'){
   this.log({client:next.name,workspace:w.name,op,args:{}},'Automatic access granted',false)
  }
 }
 if(old){Object.assign(old,next);delete old.inputReview}else this.data.clients.push(next)
  this.ownerEvent(old?'Permissions updated':'Connection created',next.name)
  this.notify();return next
 }
 reviewInput({id,restore}={}){
  if(typeof restore!=='boolean')throw Error('Choose whether to keep keyboard and mouse control off or restore it.')
  this.expire()
  const client=this.client(id)
  if(!client.inputReview)throw Error('No desktop input review is pending. Refresh Connections.')
  this.clear(id)
  if(!restore)for(const rule of Object.values(client.rules))if(rule&&typeof rule==='object')rule.input='off'
  client.inputReviewed=true
  delete client.inputReview
  this.log({client:client.name,workspace:'All',op:'input',args:{}},restore?'Input access restored after review':'Input access turned off after review',false)
  this.notify()
  return client
 }
 restrict(id){
  const client=this.client(id)
  if(!client.whole)return
  // Drop the saved grant before the picker opens, even if the edit is abandoned.
  this.clear(id)
  Object.assign(client,{whole:false,volumes:[],rules:{}})
  syncInputReview(client)
  this.notify()
 }
 clear(id,channel){
  this.epoch++
  if(!id&&!channel)this.relay?.stop()
  if(!channel){this.skills.clear(id);this.plugins.clear(id);this.upstreams.clear(id)}
  if(!channel)for(const [owner,grant] of this.trust){
   if(id&&owner!==id)continue
   this.trust.delete(owner)
   this.log({client:grant.name,workspace:'Selected tools',op:'Trusted session',args:{}},'Ended',false)
  }
  const matches=r=>(!id||r.id===id)&&(!channel||r.channel===channel||r.channel?.startsWith(channel+':'))
 for(const grant of this.deviceGrants.values())if(matches(grant))this.stopDevices(grant.id)
 this.tabBridge?.clear(id,channel)
 this.screenCapture?.clear(matches)
 this.searchCache.clear(matches)
 this.tasks.clear(matches)
 this.automations.clear(matches)
 this.workflows.clear(matches)
 for(const [key,s] of this.snapshots)if(matches(s))this.snapshots.delete(key)
 if(this.browser)for(const [owner,scope] of this.browserOwners)if(matches(scope)){this.browser.clear(owner);this.browserOwners.delete(owner)}
 // Settings saves use the global epoch, but only affected requests lose their grant.
  for(const r of this.active.values())if(matches(r)){r.cancelled=true;r.abort?.abort()}
  for(const map of [this.queue,this.done])for(const [key,r] of map)if(matches(r)){
 map.delete(key)
 if(map===this.queue)this.log(r,'Cancelled',false)
 }
 }
 remove(id){this.workflows.remove(j=>j.workspace===id);this.backups=this.backups.filter(b=>b.w.id!==id);this.data.folders=this.data.folders.filter(w=>w.id!==id)
 this.epoch++
 for(const c of this.data.clients)if(c.rules[id]){delete c.rules[id];syncInputReview(c);this.clear(c.id)}
 this.notify()}
 ownerEvent(outcome,client='Owner'){
  this.log({client,workspace:'All',op:'Access',args:{}},outcome,false)
 }
 revoke(id){const name=this.client(id).name;this.clear(id);this.workflows.remove(j=>j.id===id);this.data.clients=this.data.clients.filter(c=>c.id!==id);this.ownerEvent('Connection revoked',name);this.notify()}
 pause(value){
 if(typeof value!=='boolean')throw Error('Sharing state must be a boolean.')
 const changed=this.paused!==value
 this.paused=value
 if(value)this.clear()
 if(changed)this.ownerEvent(value?'Sharing paused':'Sharing resumed')
 this.notify()
 }
 limits(){return normalizeLimits(this.data.limits)}
 setLimits(next){this.data.limits=normalizeLimits(next);this.notify();return this.data.limits}
 client(id){const c=this.data.clients.find(c=>c.id===id);if(!c)throw Error('Access revoked');return c}
 locations(id){
 if(this.paused)throw Error('Sharing paused: the owner has paused PC Use on their computer. Ask them to choose Resume sharing, then try again.')
 const c=this.client(id)
 if(c.expiresAt&&c.expiresAt<=Date.now())throw Error('Temporary access expired')
 return (c.whole?c.volumes:this.data.folders).filter(w=>c.rules[w.id]&&Object.entries(c.rules[w.id]).some(([op,v])=>v!=='off'&&!(op==='input'&&c.inputReview)))
 }
 log(r,outcome,notify=true){
 if(r.completedDuringChange)outcome='Completed during policy change'
 const inputDetail=r.inputDetail
 // Correlation identifiers are independent of approval keys and authentication grants.
 r.requestId??=randomUUID()
 const entry={eventId:randomUUID(),requestId:r.requestId,time:Date.now(),client:r.client,workspace:r.workspace,path:inputDetail?'.':r.args.path||r.args.cwd||'.',op:r.op,outcome}
 if(r.plugin)entry.plugin={id:r.plugin.id,tool:r.plugin.tool}
 if(inputDetail){
  // A single row follows this request through approval and dispatch.
  entry.inputDetail=inputDetail
  if(r.audit){
   const index=this.data.log.indexOf(r.audit)
   if(index>=0)this.data.log.splice(index,1)
   if(outcome!=='Started')entry.time=r.audit.time
  }
  r.audit=entry
 }
 this.data.log.unshift(cleanAudit(entry))
 this.data.log.length=Math.min(this.data.log.length,1000);if(notify)this.notify()
 }
 startTrust({id,minutes,tools}){
  this.expire()
  const client=this.client(id)
  if(this.trust.has(id))throw Error('End the current trusted session first.')
  if(![0,15,60,480].includes(minutes))throw Error('Invalid duration')
  if(!Array.isArray(tools)||!tools.length)throw Error('Choose at least one tool.')
  const folders=new Map((client.whole?client.volumes:this.data.folders).map(w=>[w.id,w]))
  const selected=new Set()
  for(const tool of tools){
   if(!Array.isArray(tool)||tool.length!==2)throw Error('Invalid tool selection.')
   const [folder,op]=tool
   if(!folders.has(folder))throw Error('Workspace unavailable.')
   if(op==='input'&&client.inputReview)throw Error('Review keyboard and mouse control before trusting it.')
   if(!operations.includes(op)||client.rules[folder]?.[op]!=='ask')throw Error('Only tools set to Ask every time can be trusted.')
   const key=JSON.stringify([folder,op])
   if(selected.has(key))throw Error('Duplicate tool selection.')
   selected.add(key)
  }
  const until=minutes?Date.now()+minutes*60000:null
  this.trust.set(id,{name:client.name,tools:structuredClone(tools),until})
  for(const [folder,op] of tools){
   const w=folders.get(folder)
   this.log({client:client.name,workspace:w?.name,op,args:{}},minutes?'Trusted for '+minutes+' min':'Trusted until pause',false)
  }
  this.notify()
 }
 endTrust(id){
  if(!this.trust.has(id))return
  this.clear(id)
  this.notify()
 }
 permission(client,folder,op){
  if(op==='input'&&client.inputReview)return 'off'
  const value=client.rules[folder]?.[op]
  if(value!=='ask')return value
  const grant=this.trust.get(client.id)
  if(!grant||(grant.until&&grant.until<=Date.now()))return value
  return grant.tools.some(([w,key])=>folder===w&&key===op)?'allow':value
 }
 limitAccess(id,minutes){
  this.expire()
  const client=this.client(id)
  if(![0,15,60,480].includes(minutes))throw Error('Invalid duration')
  client.expiresAt=minutes?Date.now()+minutes*60000:undefined
  this.ownerEvent(minutes?'Limited to '+minutes+' min':'Time limit removed',client.name)
  this.notify()
 }
 shareDevices(id,fleet){
  if(!this.locations(id).length)throw Error('No active connection.')
  this.stopDevices(id)
  const client=this.client(id)
  const expiresAt=Math.min(client.expiresAt||Infinity,Date.now()+3600000)
  this.deviceGrants.set(id,{id,fleet,expiresAt,client:client.name})
  this.log({client:client.name,workspace:'Paired devices',op:'Devices',args:{}},'Shared for up to one hour')
 }
 stopDevices(id){
  const grant=this.deviceGrants.get(id)
  if(!grant)return
  this.deviceGrants.delete(id)
  void grant.fleet.close()
  this.log({client:grant.client,workspace:'Paired devices',op:'Devices',args:{}},'Stopped',false)
 }
 checkActive(id){
  if(full(this.active,id,10))throw Error('Server busy')
 }
 checkQueue(id){
  if(full(this.queue,id,20))throw Error('Approval queue full')
 }
 async deviceCall(id,channel,name,args,signal){
  this.expire()
  const grant=this.deviceGrants.get(id)
  if(!grant||!channel||grant.channel&&grant.channel!==channel||!this.locations(id).length)throw Error('Device access denied.')
  this.checkActive(id)
  const key=randomUUID()
  this.active.set(key,{id,channel})
  grant.channel=channel
  const event={client:grant.client,workspace:'Paired devices',op:name,args:{}}
  try{
   const result=await grant.fleet.call(name,args,signal)
   this.expire()
   if(this.deviceGrants.get(id)!==grant)throw Error('Device access ended.')
   this.log(event,result.state||'Allowed')
   return result
  }catch(e){this.log(event,'Stopped or denied');throw e}
  finally{this.active.delete(key)}
 }
 expire(){
 this.searchCache.sweep()
 for(const grant of this.deviceGrants.values())if(grant.expiresAt<=Date.now()){this.stopDevices(grant.id);this.notify()}
 for(const [id,grant] of this.trust)if(grant.until&&grant.until<=Date.now())this.endTrust(id)
 for(const client of this.data.clients)if(client.expiresAt&&client.expiresAt<=Date.now()){
  this.clear(client.id)
  for(const rule of Object.values(client.rules))for(const op of Object.keys(rule))rule[op]='off'
  delete client.expiresAt
  syncInputReview(client)
  this.log({client:client.name,workspace:'All',op:'Temporary access',args:{}},'Expired')
 }
 for(const [k,r] of this.queue)if(r.expires<=Date.now()){this.queue.delete(k);this.finish(k,r,{error:'Timed out'});this.log(r,'Timed out')}
 for(const [k,r] of this.done)if(r.expires<=Date.now())this.done.delete(k)
 }
 check(r){
 if(r.plugin&&this.plugins.require(r.id,r.plugin.id).digest!==r.plugin.digest)throw Error('Plugin grant changed.')
 const w=this.locations(r.id).find(w=>w.id===r.args.workspace)
 if(!w)throw Error('Workspace denied')
 r.workspace=w.name
 const client=this.client(r.id);const rule=client.rules[w.id]
 if(r.op==='bulk_files'){
  const items=r.args.items
  if(!Array.isArray(items)||!items.length||items.length>32)throw Error('Choose 1–32 files')
  for(const item of items){
   if(!['copy_file','move_file','rename_file'].includes(item.op)||!['ask','allow'].includes(rule[item.op]))throw Error('Permission denied')
  }
  r.w=w
  return true
 }
 if(r.op==='workflow_resume'){
  r.upload=this.workflows.review(r.args.key,scopeOf(r))
  r.w=w
  return true
 }
 if(r.op==='workflow_create'){
  r.args=this.workflows.validate(r.id,r.args,true)
  r.w=w
  return true
 }
 if(['workflow_list','workflow_cancel','schedule_list','schedule_cancel'].includes(r.op)){
  if(!['ask','allow'].includes(rule.schedule))throw Error('Permission denied')
  r.w=w
  return false
 }
 const operation=terminalOps.includes(r.op)?'terminal_start':r.op==='version'?r.args.forOperation:r.op
 if(!operations.includes(operation)||(r.op==='version'&&!changes.includes(operation)))throw Error('Unknown operation')
 const permission=op=>this.permission(client,w.id,op)
 const permissions=[permission(operation)]
 if(r.scheduled)permissions.push(permission('schedule'))
 if(r.op==='schedule')permissions.push(permission('execute_command'))
 if(r.op==='semantic_search')permissions.push(permission('read'))
 if(r.op==='search'&&r.args.content)permissions.push(permission('read'))
 if(['copy_file','move_file'].includes(r.op)&&r.args.destinationWorkspace&&r.args.destinationWorkspace!==r.args.workspace){
  const destW=this.locations(r.id).find(x=>x.id===r.args.destinationWorkspace)
  if(!destW)throw Error('Destination workspace denied')
  permissions.push(this.permission(client,destW.id,operation))
  r.destW=destW;r.destWorkspace=destW.name
 }
 if(permissions.some(p=>!['ask','allow'].includes(p)))throw Error('Permission denied')
 if(['terminal_start','execute_command','schedule'].includes(r.op)){
  r.policy=normalizeSandbox(client.sandbox)
  validateInvocation(r.policy,r.args,w)
 }
 if(r.op==='input'){
  authorizeInput(client,r)
  if(r.args.action==='launch'&&normalizeSandbox(client.sandbox).mode!=='native')throw Error('Desktop launch unavailable under a command sandbox.')
 }
 // A shell shortcut never substitutes a command grant for desktop access.
 if(['terminal_start','execute_command'].includes(r.op)&&!r.scheduled&&!r.workflow&&!r.plugin&&r.policy.mode==='native'){
  const launch=desktopCommand(r.args)
  if(launch){
   const access=permission('input')
   if(!['ask','allow'].includes(access))throw Error('Desktop launch permission denied.')
   authorizeInput(client,{args:launch})
   permissions.push(access)
   r.launch={...launch,workspace:w.id}
   r.inputDetail=auditInput('input',launch)
  }
 }
 r.w=w
 if(r.op==="browser"&&r.args.target!=="shared"&&(["upload","download"].includes(r.args.action)||r.args.data!==undefined||r.args.filename!==undefined))throw Error("File transfers require a shared tab.")
 if(r.op==='browser'&&r.args.target==='shared'){
  if(!this.tabBridge)throw Error('Browser extension bridge unavailable.')
  if(r.args.action!=='list')this.tabBridge.check(r)
 }
 if(terminalOps.includes(r.op)){
  if(!['terminal_start','terminal_list'].includes(r.op))this.tasks.get(r)
  return ['terminal_start','terminal_input'].includes(r.op)&&permissions.includes('ask')
 }
 return permissions.includes('ask')
 }
 async proposeWorkflow(id,plan){
  if(plan?.trigger?.kind==='event')throw Error('File events require an MCP sign-in. Create that workflow through the assistant.')
  // Local drafts enter the same queue as remote proposals, with a private owner channel.
  return this.call(id,'workflow_create',plan,'desktop:'+randomUUID())
 }
 async call(id,op,args,channel,scheduled=false,plugin){
 this.expire()
 const r={id,op,channel,scheduled,plugin,args:structuredClone(args),client:this.client(id).name,workspace:'Restricted',expires:Date.now()+120000}
 r.inputDetail=auditInput(op,r.args)
 if(full(this.active,id,10)){
  if(r.inputDetail)this.log(r,'Busy')
  throw Error('Server busy')
 }
 const pending=randomUUID()
 this.active.set(pending,r)
 try{
 if(this.check(r)){
 this.checkQueue(id)
 const helperArgs=['input','schedule','workflow_create','workflow_resume','desktop','execute_command','terminal_start','terminal_input','browser'].includes(op)
  ?{op:'resolve_cwd',path:r.args.cwd||'.'}
  :{...r.args,op:['find_files','semantic_search'].includes(op)?'snapshot':op,preview:true,destRoot:r.destW?.root,destID:r.destW?.identity,limits:this.limits()}
 const preview=op==='bulk_files'?await this.bulk(r,true):await helper(r.w,helperArgs)
 this.expire()
 if(r.cancelled)throw Error('Permissions changed')
 this.checkQueue(id)
 if(op==='browser'&&r.args.target==='shared'){
  const {data,value,...safe}=r.args
  r.upload={...safe,origin:r.sharedOrigin,...(value===undefined?{}:{characters:value.length}),...(data===undefined?{}:{bytes:Buffer.byteLength(data,'base64')})}
 }
 if(op==='upload_binary')r.upload={bytes:preview.bytes,sha256:preview.sha256}
 r.parent=preview.parent
 if(preview.version)r.pin=preview.version
 if(preview.after!==undefined){
 const patch=createTwoFilesPatch('Current','Proposed',preview.before||'',preview.after,'','',{timeout:100,maxEditLength:2000})
 r.diff=patch?.length<=100000?patch:'Large change · '+Buffer.byteLength(preview.after)+' bytes proposed. Deny if unsure.'
 }
 this.queue.set(pending,r);this.log(r,'Pending')
 return {pending,instruction:'Wait for desktop approval, then call approval_result with this request ID.'}
 }
 const result=await this.run(r);this.log(r,'Allowed');return result
 }catch(e){this.log(r,r.audit?.outcome==='Started'?'Failed':'Blocked');throw e}finally{this.active.delete(pending)}
 }
 history(){
  return this.backups.map(({key,time,path,w,client})=>({key,time,path,workspace:w.name,client}))
 }
 async restore(key,guard){
  const entry=this.backups.find(b=>b.key===key)
  if(!entry)throw Error('Backup unavailable')
  const {w,path,before,after,client}=entry
  const limits=this.limits()
  const current=await helper(w,{op:'read',path,limits})
  guard?.()
  if(current.text!==after)throw Error('File changed since this edit. Restore cancelled.')
  await helper(w,{op:'write',path,limits,version:current.version,text:before})
  this.backups=this.backups.filter(b=>b!==entry)
  this.log({client,workspace:w.name,args:{path},op:'restore'},guard?'Workflow rollback':'Restored by owner')
 }
 async edit(r){
  const args={...r.args,op:r.op,limits:this.limits()}
  const {before,after}=await helper(r.w,{...args,preview:true})
  this.expire()
  if(r.cancelled)throw Error('Permissions changed')
  const result=await helper(r.w,args)
  const bytes=Buffer.byteLength(before)+Buffer.byteLength(after)
  const budget=32*1024*1024
  if(bytes<=budget&&!r.cancelled){
   r.backup=randomUUID()
   this.backups.unshift({key:r.backup,time:Date.now(),w:r.w,path:args.path,client:r.client,before,after,bytes})
   let total=0
   this.backups=this.backups.slice(0,100).filter(b=>(total+=b.bytes)<=budget)
  }
  return result
 }
 async bulk(r,preview){
  const completed=[]
  for(const {op,path,newName,destination} of r.args.items){
   this.expire()
   if(r.cancelled)throw Error('Permissions changed')
   this.check(r)
   try{
    const result=await helper(r.w,{op,path,newName,destination,preview,limits:this.limits()})
    if(!preview)completed.push(result)
   }catch(err){
    if(preview)throw err
    return {completed,failedIndex:completed.length,error:err.message}
   }
  }
  return {completed}
 }
 async snapshot(r){
  const key=JSON.stringify([r.id,r.channel,r.w.id,r.args.path])
  const prev=this.snapshots.get(key)
  const {entries,partial}=await helper(r.w,{op:'snapshot',path:r.args.path,parent:r.parent})
  this.expire()
  if(r.cancelled)throw Error('Permissions changed')
  if(partial)return {partial:true,reason:'Scan limit reached. Choose a smaller directory. Baseline unchanged.'}
  const current=new Map(entries.map(e=>[e.path,e]))
  const changes=[]
  if(prev){
   for(const [path,e] of current){
    const old=prev.entries.get(path)
    if(!old)changes.push({path,change:'created'})
    else if(e.size!==old.size||e.modified!==old.modified||e.folder!==old.folder)changes.push({path,change:'modified'})
   }
   for(const path of prev.entries.keys())if(!current.has(path))changes.push({path,change:'removed'})
  }
  this.snapshots.delete(key)
  if(this.snapshots.size>=16)this.snapshots.delete(this.snapshots.keys().next().value)
  this.snapshots.set(key,{...scopeOf(r),entries:current})
  return {baseline:!prev,count:entries.length,changes}
 }
 async browseWeb(r){
  if(r.args.target==='shared')return this.tabBridge.run(r)
  if(!this.browser){
   this.browser=new (require('../desktop/browser.cjs').Browser)()
   this.browserOwners=new Map()
  }
  const owner=JSON.stringify([r.id,r.channel,r.w.id])
  this.browserOwners.set(owner,{id:r.id,channel:r.channel})
  return this.browser.run(owner,r.args)
 }
 stopScreenCapture(id){
  if(!this.screenCapture)return
  const had=this.screenCapture.list().some(s=>!id||s.id===id)
  this.screenCapture.clear(id?entry=>entry.id===id:undefined)
  if(had){
   this.ownerEvent('Screen capture stopped')
   this.notify()
  }
 }
 async runDesktop(r){
  return require('../desktop/desktop.cjs').desktop(r.args,{
   captureSession:this.screenCapture,
   captureScope:{id:r.id,channel:r.channel,client:r.client},
   signal:r.abort?.signal,
  })
 }
 async launchDesktop(r){
  await helper(r.w,{op:'resolve_cwd',path:r.args.cwd||'.'})
  this.expire()
  if(r.cancelled||this.paused||r.abort.signal.aborted||Date.now()>=r.expires)throw Error('Desktop request cancelled.')
  if(this.check(r)&&!r.approved)throw Error('Approval required.')
  const result=await this.desktopInput({...r,args:r.launch})
  if(r.cancelled||r.abort.signal.aborted)throw Error('Desktop request cancelled.')
  const stdout='Dispatched '+result.binary+' to the desktop.\n'
  if(r.op==='terminal_start')return this.tasks.completedLaunch(r,stdout)
  return {exitCode:0,stdout,stderr:'',timedOut:false,truncated:false,cwd:r.args.cwd||'.'}
 }
 async run(r){
 const mutation=['input','compress_zip','extract_zip','upload_binary','bulk_files',...changes,'create','copy_file','move_file','rename_file','execute_command'].includes(r.op)
 const execute=async()=>{
 this.expire()
 if(r.cancelled)throw Error('Permissions changed')
 if(this.check(r)&&!r.approved)throw Error('Approval required. Retry the request.')
 if(Date.now()>=r.expires)throw Error('Timed out')
 if(r.inputDetail){
  this.log(r,'Started')
  if(r.cancelled||this.paused)throw Error('Sharing paused before input')
 }
 if(r.launch||['input','terminal_start','desktop'].includes(r.op))r.abort=new AbortController()
 const out=r.launch?await this.launchDesktop(r)
  :['find_files','semantic_search'].includes(r.op)?await require('../files/search.cjs').search(r,this.limits(),this.searchCache,()=>{
    if(this.check(r)&&!r.approved)throw Error('Search requires approval.')
   })
  :r.op==='snapshot'?await this.snapshot(r)
  :r.op==='workflow_resume'?this.workflows.resume(r.args.key,scopeOf(r))
  :r.op==='workflow_create'?this.workflows.add(scopeOf(r),r.args)
  :r.op==='workflow_list'?{workflows:this.workflows.list(scopeOf(r))}
  :r.op==='workflow_cancel'?this.workflows.cancel(r.args.key,scopeOf(r))
  :r.op==='schedule'?this.automations.add(scopeOf(r),r.args)
  :r.op==='schedule_list'?{schedules:this.automations.list(scopeOf(r))}
  :r.op==='schedule_cancel'?this.automations.cancel(scopeOf(r),r.args.key)
  :r.op==='input'?await this.desktopInput(r)
  :['write','modify'].includes(r.op)?await this.edit(r)
  :r.op==='bulk_files'?await this.bulk(r,false)
  :r.op==='desktop'?await this.runDesktop(r)
  :terminalOps.includes(r.op)?await this.tasks.run(r)
  :r.op==='browser'?await this.browseWeb(r)
  :r.op==='execute_command'
  ?await runCommand(r.w,r.args,(r.abort=new AbortController()).signal,{policy:r.policy})
  :await helper(r.w,{...r.args,op:r.op,parent:r.parent,destRoot:r.destW?.root,destID:r.destW?.identity,limits:this.limits()},this.trash)
 // Grants can expire while a helper is running, before the next timer tick.
 this.expire()
 if(r.cancelled){
 // A dispatched mutation can finish even though its result must be withheld.
 r.completedDuringChange=mutation
 throw Error('Policy changed during request')
 }
 if(r.pin&&out.version!==r.pin)throw Error('Version conflict')
 const event=({write:'file_updated',modify:'file_updated',create:'file_created',upload_binary:'file_created',copy_file:'file_created',move_file:'file_moved',rename_file:'file_moved'})[r.op]
 if(event&&!r.workflow)void Promise.all([this.automations.emit(scopeOf(r),event),this.workflows.emit(scopeOf(r),event,r.destW?undefined:out.destination??r.args.path)]).catch(()=>this.pause(true))
 return out
 }
 if(!mutation)return execute()
 const task=this.tail.then(execute);this.tail=task.catch(()=>{});return task
 }
 finish(key,r,result){
 let bytes=resultSize(result)
 if(bytes>resultBudget){
  result={error:'Result too large to retain. Check for side effects before retrying.'}
  bytes=resultSize(result)
 }
 // Evict from the sender first, then enforce the shared budget in insertion order.
 for(const shared of [false,true]){
  const rows=[...this.done].filter(([,row])=>shared||row.id===r.id)
  let total=bytes+rows.reduce((sum,[,row])=>sum+row.bytes,0)
  while(rows.length>=(shared?24:12)||total>resultBudget*(shared?2:1)){
   const [old,row]=rows.shift()
   total-=row.bytes
   this.done.delete(old)
  }
 }
 this.done.set(key,{bytes,id:r.id,channel:r.channel,upstream:r.upstream,plugin:r.plugin,result,expires:Date.now()+120000})
 }
 async decide(key,yes){
 if(typeof yes!=='boolean')throw Error('Approval must be a boolean.')
 this.expire()
 const r=this.queue.get(key);if(!r)throw Error('Request expired or cancelled')
 if(yes)this.checkActive(r.id)
 this.queue.delete(key)
 let result={error:'Denied'}
 if(yes){
 r.approved=true
 this.active.set(key,r)
 try{result=r.upstream?await this.upstreams.run(r):await this.run(r)}catch(e){result={error:e.message}}
 finally{this.active.delete(key)}
 }
 if(!r.cancelled)this.finish(key,r,result)
 this.log(r,!yes?'Denied':result.error?'Failed':'Approved')
 return result
 }
 result(id,key,channel){
 this.expire();this.locations(id)
 const request=this.queue.get(key)||this.active.get(key)
 if(request?.id===id&&request.channel===channel&&!request.cancelled)return {pending:key}
 const entry=this.done.get(key)
 if(!entry||entry.id!==id||entry.channel!==channel)throw Error('Unknown or expired request')
 this.done.delete(key);return entry.result
 }
 pending(){return [...this.queue].map(([key,r])=>({key,...(r.op==='workflow_create'&&r.channel?.startsWith('desktop:')?{desktopDraft:true}:{}),client:r.client,plugin:r.plugin,inputTarget:r.inputTarget?.name,desktopLaunch:r.launch?.app,workspace:r.workspace,destWorkspace:r.destWorkspace,op:r.op,environment:r.policy,path:r.args.path||r.args.cwd||'.',destination:r.args.destination,newName:r.args.newName,command:r.args.command,details:r.details||r.upload||(['input','schedule','workflow_create','desktop','bulk_files','terminal_start','terminal_input','browser'].includes(r.op)?r.args:undefined),cwd:r.args.cwd,query:r.args.query,content:r.args.content,folder:r.args.folder,forOperation:r.args.forOperation,diff:r.diff,expires:r.expires}))}
}
module.exports={Control,operations,defaultLimits}
