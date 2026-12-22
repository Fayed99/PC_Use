'use strict'
const {requireClean}=require('../core/credential-guard.cjs')
const {randomUUID}=require('node:crypto')
const {setTimeout:delay}=require('node:timers/promises')
const {parseWorkflow}=require('./workflow-schema.cjs')
const {WorkflowHooks}=require('./workflow-hooks.cjs')
const active=new Set(['waiting','running'])
const safe=step=>step?.op==='read'||step?.op==='browser'&&['inspect','network'].includes(step.action)
const matches=(j,s)=>j.id===s.id&&j.workspace===s.workspace&&j.channel===s.channel
const {nextCalendar}=require('./workflow-calendar.cjs')
const {matchesEvent}=require('./workflow-events.cjs')
function conditionMatches({fromStep,operator,value},outputs){
 const text=outputs.get(fromStep)
 if(typeof text!=='string')throw Error('Condition requires a complete read of at most 256 KiB.')
 switch(operator){
  case 'equals':return text===value
  case 'not_equals':return text!==value
  case 'contains':return text.includes(value)
  case 'not_contains':return !text.includes(value)
  default:throw Error('Unsupported condition')
 }
}
const limit=64
class Workflows{
 constructor(c){
  this.c=c
  this.hooks=new WorkflowHooks()
  this.running=new Map()
  this.jobs=c.data.workflows??=[]
  for(const j of this.jobs){
   if(active.has(j.state))this.suspend(j)
  }
 }
 validate(id,args,creating=false){
  const plan=parseWorkflow(args)
  requireClean(plan)
  for(const step of plan.steps){
   if(step.op==='browser'&&step.action==='fill'&&/password|passwd|passcode|api[-_]?key|secret|token|one-time-code|\botp\b/i.test(step.selector)){
    throw Error('Do not save credentials in browser fill steps. Complete sign-in separately.')
   }
  }
  const now=Date.now()
  if(plan.trigger.seconds>=plan.ttlSeconds||creating&&plan.trigger.kind==='calendar'&&nextCalendar(plan.trigger,now)>=now+plan.ttlSeconds*1000)throw Error('Expiry must be later than the first run.')
  const w=this.c.locations(id).find(w=>w.id===plan.workspace)
  if(!w)throw Error('Workspace denied')
  const client=this.c.client(id)
  const rule=client.rules[w.id]
  for(const step of plan.steps)if(step.op==='execute_command'){
   const policy=require('../execution/sandbox-policy.cjs')
   policy.validateInvocation(client.sandbox,step,w)
   if(step.sandbox===undefined&&policy.normalizeSandbox(client.sandbox).mode==='native')throw Error('Choose sandbox true or false for native workflow commands.')
  }
  for(const op of ['schedule',...plan.steps.map(s=>s.op)]){
   if(!['ask','allow'].includes(rule[op]))throw Error('Permission denied for '+op)
  }
  return plan
 }
 add(scope,args){
  const plan=this.validate(scope.id,args,true)
  if(this.jobs.length>=limit||this.jobs.filter(j=>j.id===scope.id).length>=16)throw Error('Remove an old workflow first.')
  const now=Date.now()
  const job={...scope,plan,key:randomUUID(),state:'waiting',runs:0,history:[],
   expiresAt:now+plan.ttlSeconds*1000,next:plan.trigger.kind==='calendar'?nextCalendar(plan.trigger,now):plan.trigger.seconds?now+plan.trigger.seconds*1000:null}
  if(job.next!==null&&job.next>=job.expiresAt)throw Error('Expiry must be later than the first run.')
  this.jobs.push(job)
  this.c.notify()
  return this.view(job)
 }
 view(j){
  const {key,state,runs,expiresAt,next,history}=j
  return structuredClone({key,state,runs,expiresAt,next,history,name:j.plan.name,trigger:j.plan.trigger})
 }
 list(scope){return this.jobs.filter(j=>matches(j,scope)).map(j=>this.view(j))}
 get(key,scope){
  const j=this.jobs.find(j=>j.key===key&&(!scope||matches(j,scope)))
  if(!j)throw Error('Workflow not found')
  return j
 }
 suspend(j){
  this.hooks.clear(j.key)
  if(j.plan.trigger.kind==='event')j.next=null
  const run=this.running.get(j.key)
  if(run){
   run.cancelled=true
   run.abort.abort()
   if(run.request){run.request.cancelled=true;run.request.abort?.abort()}
   this.closeBrowser(run)
  }
  if(!active.has(j.state))return
  // Browser sessions and rollback snapshots do not survive an interruption.
  const uncertain=j.state==='running'&&(!Number.isInteger(j.index)||j.index<0||j.index>=j.plan.steps.length)
  const unsafe=uncertain||(j.inFlight&&!safe(j.plan.steps[j.index]))||
   (j.index>0&&j.plan.steps.slice(0,j.index).some(s=>s.op!=='read'))
  j.recover=j.state==='running'&&!unsafe
  j.state=unsafe?'interrupted':'paused'
  if(j.history.at(-1)?.state==='running')j.history.at(-1).state=j.state
 }
 remove(predicate){
  for(const j of [...this.jobs])if(predicate(j)){
   this.suspend(j)
   this.jobs.splice(this.jobs.indexOf(j),1)
  }
 }
 clear(predicate){
  for(const j of this.jobs)if(predicate(j))this.suspend(j)
 }
 cancel(key,scope){
  const job=this.get(key,scope)
  this.suspend(job)
  this.jobs.splice(this.jobs.indexOf(job),1)
  this.c.notify()
  return {cancelled:true}
 }
 review(key,scope){
  const j=this.get(key)
  if(j.id!==scope.id||j.workspace!==scope.workspace||j.state!=='paused')throw Error('Paused workflow not found')
  return this.validate(j.id,j.plan)
 }
 resume(key,scope){
  const j=this.get(key)
  if(j.state!=='paused'||this.running.has(key))throw Error('Only paused workflows can resume. Review interrupted actions before creating a replacement.')
  if(j.expiresAt<=Date.now()||!j.recover&&j.runs>=j.plan.maxRuns)throw Error('Workflow expired')
  j.plan=this.validate(j.id,j.plan)
  if(j.workspace!==j.plan.workspace)throw Error('Workspace changed')
  if(scope){
   this.review(key,scope)
   j.channel=scope.channel
  }
  if(j.plan.trigger.kind==='calendar'&&!j.recover)j.next=nextCalendar(j.plan.trigger,Date.now())
  j.state='waiting'
  this.c.notify()
  return this.view(j)
 }
 issue(key){
  const j=this.get(key)
  if(j.plan.trigger.kind!=='webhook'||j.state!=='waiting'||j.expiresAt<=Date.now())throw Error('Webhook unavailable')
  this.validate(j.id,j.plan)
  return this.hooks.issue(key)
 }
 webhook(key){
  const j=this.get(key)
  if(j.plan.trigger.kind!=='webhook'||!this.ready(j,Date.now()))throw Error('Workflow unavailable')
  void this.fire(j).catch(()=>this.c.pause(true))
 }
 ready(j,now){
  return !this.c.paused&&j.state==='waiting'&&j.expiresAt>now&&
   !this.running.has(j.key)&&this.running.size<4&&(!j.last||now-j.last>=10000||j.recover)
 }
 async tick(now=Date.now()){
  const pending=[]
  for(const j of this.jobs){
   if(j.expiresAt<=now&&['waiting','running','paused'].includes(j.state)){
    this.suspend(j);j.state='expired';this.c.notify()
   }else if(this.ready(j,now)&&(j.recover||j.next!==null&&j.next<=now))pending.push(this.fire(j,now))
  }
  await Promise.all(pending)
 }
 async emit(scope,event,path,now=Date.now()){
  const pending=[]
  for(const j of this.jobs){
   const trigger=j.plan.trigger
   if(!matches(j,scope)||trigger.kind!=='event'||!matchesEvent(trigger,event,path))continue
   if(trigger.debounceSeconds){
    if(this.c.paused||j.state!=='waiting'||j.expiresAt<=now||j.recover)continue
    // Retain only the deadline. No path or file contents enter the saved plan.
    j.next=Math.max(now+trigger.debounceSeconds*1000,(j.last||0)+10000)
   }else if(this.ready(j,now))pending.push(this.fire(j,now))
  }
  await Promise.all(pending)
 }
 check(j,run){
  if(run.cancelled||j.state!=='running'||this.c.paused||j.expiresAt<=Date.now())throw Error('Stopped')
  this.validate(j.id,j.plan)
 }
 closeBrowser(run){
  if(run.owner){
   this.c.browser?.clear(run.owner)
   this.c.browserOwners?.delete(run.owner)
  }
 }
 async step(j,run,step){
  const {op,when,...args}=step
  if(op==='create'&&typeof args.text==='object'){
   const text=run.outputs.get(args.text.fromStep)
   if(typeof text!=='string')throw Error('Text result unavailable or too large.')
   args.text=text
  }
  if(op==='browser'&&step.action!=='open')args.tab=run.tab
  const r={id:j.id,op,args:{...args,workspace:j.workspace},channel:run.channel,scheduled:true,approved:true,
   client:this.c.client(j.id).name,expires:Math.min(Date.now()+180000,j.expiresAt),workflow:true}
  this.c.checkActive(r.id)
  const key=randomUUID()
  this.c.active.set(key,r)
  run.request=r
  if(op==='browser')run.owner=JSON.stringify([r.id,r.channel,j.workspace])
  try{
   const out=await this.c.run(r)
   if(op==='browser'&&args.action==='open')run.tab=out.tab
   if(r.backup)run.backups.push(r.backup)
   const text=op==='execute_command'?out.stdout:out.text
   if(typeof text==='string'&&!out.truncated&&Buffer.byteLength(text)<=256*1024)run.outputs.set(j.index+1,text)
   if(out.error||op==='execute_command'&&(out.exitCode!==0||out.timedOut))throw Error('Step failed')
  }finally{this.c.active.delete(key);run.request=null}
 }
 async fire(j,now=Date.now()){
  const run={outputs:new Map(),abort:new AbortController(),channel:'workflow:'+randomUUID(),backups:[]}
  this.running.set(j.key,run)
  const record={time:now,state:'running',steps:[]}
  const {plan}=j
  if(plan.trigger.kind==='event')j.next=null
  if(!j.recover)j.runs++
  j.index=0
  j.recover=false
  j.last=record.time
  j.state='running'
  j.history.push(record)
  if(j.history.length>20)j.history.shift()
  try{
   for(;j.index<plan.steps.length;j.index++){
    const step=plan.steps[j.index]
    const result={op:step.op,attempts:0,state:'started'}
    record.steps.push(result)
    if(step.when){
     this.check(j,run)
     if(!conditionMatches(step.when,run.outputs)){
      result.state='skipped'
      continue
     }
    }
    while(true){
     this.check(j,run)
     result.attempts++
     j.inFlight=true
     this.c.notify()
     this.check(j,run)
     try{await this.step(j,run,step);break}
     catch(err){
      if(!safe(step)||result.attempts>plan.retries||run.cancelled)throw err
      await delay(250*2**(result.attempts-1),undefined,{signal:run.abort.signal})
     }
    }
    j.inFlight=false
    result.state='success'
   }
   this.check(j,run)
   record.state='success'
   j.state=plan.trigger.kind==='delay'||j.runs>=plan.maxRuns?'complete':'waiting'
   if(plan.trigger.kind==='calendar'){
    j.next=j.state==='waiting'?nextCalendar(plan.trigger,Math.max(now,Date.now())):null
    if(j.next>=j.expiresAt){j.state='complete';j.next=null}
   }
   if(plan.trigger.kind==='interval')j.next=Math.max(now,Date.now())+plan.trigger.seconds*1000
  }catch{
   if(run.cancelled)return
   record.state='failed'
   const last=record.steps.at(-1)
   if(last?.state==='started')last.state='failed'
   if(plan.rollback&&run.backups.length){
    record.rollback='restored'
    for(const key of run.backups.reverse()){
     try{this.check(j,run);await this.c.restore(key,()=>this.check(j,run))}
     catch{record.rollback='incomplete';break}
    }
   }
   if(!run.cancelled)j.state='failed'
  }finally{
   this.running.delete(j.key)
   this.closeBrowser(run)
   if(!run.cancelled){
    j.inFlight=false
    j.index=0
    if(j.state!=='waiting')this.hooks.clear(j.key)
    this.c.notify()
   }
  }
 }
}
module.exports={Workflows}
