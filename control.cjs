const {workspace,helper,runCommand,available}=require('./files.cjs')
const {randomUUID}=require('node:crypto')
const path=require('node:path')
const {createTwoFilesPatch}=require('diff')
const operations=['browse','search','read','read_image','read_binary','extract_document','create','write','modify','copy_file','move_file','rename_file','delete','execute_command']
const changes=['write','modify','delete']
const alwaysAsk=['execute_command']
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
function label(s){if(typeof s!=='string'||!s.trim()||s.length>64)throw Error('Choose a name up to 64 characters.');return s.trim()}
function overlap(a,b){const r=path.relative(a.normalize().toLowerCase(),b.normalize().toLowerCase());return !r||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r))}
class Control{
 constructor(data,notify=()=>{},trash){
 this.data=data||{folders:[],clients:[],log:[],origin:''}
 this.notify=notify;this.trash=trash;this.paused=true;this.queue=new Map();this.done=new Map()
 this.tail=Promise.resolve();this.active=new Map();this.epoch=0
 }
 async add(root,name){
 const folder=await workspace(root,name?label(name):null)
 if(this.data.folders.some(w=>w.identity===folder.identity))throw Error('That folder is already available.')
 this.data.folders.push(folder);this.notify();return folder
 }
 async save({id,name,rules,whole=false,confirmed},volumes=[]){
 const stamp=this.epoch
 if(whole&&confirmed!==true)throw Error('Confirm whole computer access first.')
 const old=this.data.clients.find(c=>c.id===id)
 if(id&&!old)throw Error('Connection no longer exists.')
  const next={id:id||randomUUID(),name:label(name),rules:{},whole,volumes:[],last:old?.last}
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
  if(alwaysAsk.includes(op))return [op,v==='ask'||v==='allow'?'ask':'off']
  return [op,['allow','ask'].includes(v)?v:'off']
 }))
 }
  this.clear(next.id)
 if(old)Object.assign(old,next);else this.data.clients.push(next)
  this.notify();return next
 }
 restrict(id){
  const client=this.client(id)
  if(!client.whole)return
  // Drop the saved grant before the picker opens, even if the edit is abandoned.
  this.clear(id)
  Object.assign(client,{whole:false,volumes:[],rules:{}})
  this.notify()
 }
 clear(id,channel){
  this.epoch++
  const matches=r=>(!id||r.id===id)&&(!channel||r.channel===channel)
 // Settings saves use the global epoch, but only affected requests lose their grant.
  for(const r of this.active.values())if(matches(r))r.cancelled=true
  for(const map of [this.queue,this.done])for(const [key,r] of map)if(matches(r)){
 map.delete(key)
 if(map===this.queue)this.log(r,'Cancelled',false)
 }
 }
 remove(id){this.data.folders=this.data.folders.filter(w=>w.id!==id)
 this.epoch++
 for(const c of this.data.clients)if(c.rules[id]){delete c.rules[id];this.clear(c.id)}
 this.notify()}
 revoke(id){this.clear(id);this.data.clients=this.data.clients.filter(c=>c.id!==id);this.notify()}
 pause(value){this.paused=value;if(value)this.clear();this.notify()}
 limits(){return normalizeLimits(this.data.limits)}
 setLimits(next){this.data.limits=normalizeLimits(next);this.notify();return this.data.limits}
 client(id){const c=this.data.clients.find(c=>c.id===id);if(!c)throw Error('Access revoked');return c}
 locations(id){
 if(this.paused)throw Error('Sharing paused: the owner has paused PC Use on their computer. Ask them to choose Resume sharing, then try again.')
 const c=this.client(id)
 return (c.whole?c.volumes:this.data.folders).filter(w=>c.rules[w.id]&&Object.values(c.rules[w.id]).some(v=>v!=='off'))
 }
 log(r,outcome,notify=true){
 if(r.completedDuringChange)outcome='Completed during policy change'
 this.data.log.unshift({time:Date.now(),client:r.client,workspace:r.workspace,path:r.args.path||r.args.cwd||'.',op:r.op,outcome})
 this.data.log.length=Math.min(this.data.log.length,1000);if(notify)this.notify()
 }
 expire(){
 for(const [k,r] of this.queue)if(r.expires<=Date.now()){this.queue.delete(k);this.finish(k,r,{error:'Timed out'});this.log(r,'Timed out')}
 for(const [k,r] of this.done)if(r.expires<=Date.now())this.done.delete(k)
 }
 check(r){
 const w=this.locations(r.id).find(w=>w.id===r.args.workspace)
 if(!w)throw Error('Workspace denied')
 r.workspace=w.name
 const client=this.client(r.id);const rule=client.rules[w.id]
 const operation=r.op==='version'?r.args.forOperation:r.op
 if(!operations.includes(operation)||(r.op==='version'&&!changes.includes(operation)))throw Error('Unknown operation')
 const permissions=[rule[operation]]
 if(r.op==='search'&&r.args.content)permissions.push(rule.read)
 if(['copy_file','move_file'].includes(r.op)&&r.args.destinationWorkspace&&r.args.destinationWorkspace!==r.args.workspace){
  const destW=this.locations(r.id).find(x=>x.id===r.args.destinationWorkspace)
  if(!destW)throw Error('Destination workspace denied')
  permissions.push(client.rules[destW.id][operation])
  r.destW=destW;r.destWorkspace=destW.name
 }
 if(permissions.some(p=>!['ask','allow'].includes(p)))throw Error('Permission denied')
 r.w=w
 return alwaysAsk.includes(operation)||permissions.includes('ask')
 }
 async call(id,op,args,channel){
 if(this.active.size>=10)throw Error('Server busy')
 const r={id,op,channel,args:structuredClone(args),client:this.client(id).name,workspace:'Restricted',expires:Date.now()+120000}
 const pending=randomUUID()
 this.active.set(pending,r)
 try{
 this.expire()
 if(this.check(r)){
 if(this.queue.size>=20)throw Error('Approval queue full')
 const helperArgs=op==='execute_command'
  ?{op:'resolve_cwd',path:r.args.cwd||'.'}
  :{...r.args,op,preview:true,destRoot:r.destW?.root,destID:r.destW?.identity,limits:this.limits()}
 const preview=await helper(r.w,helperArgs)
 if(r.cancelled)throw Error('Permissions changed')
 if(this.queue.size>=20)throw Error('Approval queue full')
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
 }catch(e){this.log(r,'Blocked');throw e}finally{this.active.delete(pending)}
 }
 async run(r){
 const mutation=[...changes,'create','copy_file','move_file','rename_file','execute_command'].includes(r.op)
 const execute=async()=>{
 if(r.cancelled)throw Error('Permissions changed')
 this.check(r)
 if(Date.now()>=r.expires)throw Error('Timed out')
 const out=r.op==='execute_command'
  ?await runCommand(r.w,r.args)
  :await helper(r.w,{...r.args,op:r.op,parent:r.parent,destRoot:r.destW?.root,destID:r.destW?.identity,limits:this.limits()},this.trash)
 if(r.pin&&out.version!==r.pin)throw Error('Version conflict')
 if(r.cancelled){
 // A dispatched mutation can finish even though its result must be withheld.
 r.completedDuringChange=mutation
 throw Error('Policy changed during request')
 }
 return out
 }
 if(!mutation)return execute()
 const task=this.tail.then(execute);this.tail=task.catch(()=>{});return task
 }
 finish(key,r,result){
 if(this.done.size>=24)this.done.delete(this.done.keys().next().value)
 this.done.set(key,{id:r.id,channel:r.channel,result,expires:Date.now()+120000})
 }
 async decide(key,yes){
 this.expire()
 const r=this.queue.get(key);if(!r)throw Error('Request expired or cancelled')
 this.queue.delete(key)
 let result={error:'Denied'}
 if(yes){
 this.active.set(key,r)
 try{result=await this.run(r)}catch(e){result={error:e.message}}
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
 pending(){return [...this.queue].map(([key,r])=>({key,client:r.client,workspace:r.workspace,destWorkspace:r.destWorkspace,op:r.op,path:r.args.path||r.args.cwd||'.',destination:r.args.destination,newName:r.args.newName,command:r.args.command,cwd:r.args.cwd,query:r.args.query,content:r.args.content,folder:r.args.folder,forOperation:r.args.forOperation,diff:r.diff,expires:r.expires}))}
}
module.exports={Control,operations,defaultLimits}
