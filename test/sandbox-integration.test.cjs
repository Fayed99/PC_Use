const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {spawnSync}=require('node:child_process')
const {Control}=require('../src/core/control.cjs')
const {workspace,findBwrap}=require('../src/files/files.cjs')

const POLICY={mode:'restricted',backend:'bubblewrap',limits:{storageMB:32}}

function canUseBubblewrap(){
 if(process.platform!=='linux')return false
 const exe=findBwrap()
 if(!exe)return false
 const res=spawnSync(exe,['--unshare-all','--ro-bind','/','/','--','/bin/true'],{timeout:3000})
 return res.status===0
}

async function waitFor(fn,timeoutMs=10000){
 const deadline=Date.now()+timeoutMs
 for(;;){
  const v=await fn()
  if(v)return v
  if(Date.now()>=deadline)throw Error('Timed out waiting for condition')
  await new Promise(r=>setTimeout(r,40))
 }
}

test('non-native sandbox policy rejects whole-volume connections',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-sb-whole-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const c=new Control()
 const vol=await workspace(dir,'Vol',true)
 await a.rejects(
  c.save({
   name:'WholeRestricted',
   whole:true,
   confirmed:true,
   rules:{all:{browse:'allow',execute_command:'ask'}},
   sandbox:{mode:'restricted',backend:'docker',image:'alpine:3.20'}
  },[vol]),
  /Choose a folder for isolated execution/i
 )
})

test('restricted Bubblewrap policy confines workflow and schedule commands and clears terminal sessions on pause/cancel',{skip:!canUseBubblewrap(),timeout:30000},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fp-sb-int-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 fs.writeFileSync(path.join(dir,'host.txt'),'original')

 const c=new Control()
 t.after(()=>c.pause(true))
 const w=await c.add(dir,'Work')
 const client=await c.save({
  name:'SandboxedAgent',
  rules:{[w.id]:{browse:'allow',read:'allow',schedule:'allow',execute_command:'allow',terminal_start:'allow'}},
  confirmAutomatic:true,
  sandbox:POLICY
 })
 c.pause(false)

 // Workflow command step with sandbox:false must be rejected under restricted policy
 await a.rejects(
  c.call(client.id,'workflow_create',{
   workspace:w.id,
   name:'bad_unsandboxed',
   trigger:{kind:'webhook'},
   maxRuns:1,
   ttlSeconds:300,
   retries:0,
   rollback:false,
   steps:[{op:'execute_command',command:'echo hi',cwd:'.',timeoutMs:5000,sandbox:false}]
  },'ch'),
  /sandbox/i
 )

 // Allowed workflow command step with sandbox:true runs confined and cannot change host folder
 const wfPending=await c.call(client.id,'workflow_create',{
  workspace:w.id,
  name:'confined_wf',
  trigger:{kind:'webhook'},
  maxRuns:1,
  ttlSeconds:300,
  retries:0,
  rollback:false,
  steps:[{op:'execute_command',command:'cat host.txt && echo mutated > host.txt && echo created > wf-new.txt',cwd:'.',timeoutMs:10000,sandbox:true}]
 },'ch')
 a.ok(wfPending.pending)
 const wf=await c.decide(wfPending.pending,true)
 a.ok(wf.key)
 c.workflows.webhook(wf.key)
 await waitFor(()=>{
  const list=c.workflows.list({id:client.id,workspace:w.id,channel:'ch'})
  const item=list.find(x=>x.key===wf.key)
  return item&&item.runs>=1&&item.state==='complete'&&item.history.at(-1)?.state==='success'
 })
 a.equal(fs.readFileSync(path.join(dir,'host.txt'),'utf8'),'original')
 a.equal(fs.existsSync(path.join(dir,'wf-new.txt')),false)

 // Scheduled command is also confined under Bubblewrap and cannot change host folder
 const schedOut=await c.call(client.id,'schedule',{
  workspace:w.id,
  command:'echo hacked > host.txt && echo sched > sched-new.txt',
  cwd:'.',
  delaySeconds:1
 },'ch')
 const sched=schedOut.pending?await c.decide(schedOut.pending,true):schedOut
 a.ok(sched.key)
 c.automations._now=()=>Date.now()+2000
 const [fired]=await c.automations.tick()
 a.equal(fired.key,sched.key)
 a.equal(fired.error,undefined)
 await waitFor(()=>{
  const list=c.automations.list({id:client.id,workspace:w.id,channel:'ch'})
  const item=list.find(x=>x.key===sched.key)
  return !item||item.runs>=1
 })
 a.equal(fs.readFileSync(path.join(dir,'host.txt'),'utf8'),'original')
 a.equal(fs.existsSync(path.join(dir,'sched-new.txt')),false)

 // Terminal start + explicit terminal_cancel, then second terminal cleared by pause
 const t1=await c.call(client.id,'terminal_start',{workspace:w.id,command:'sleep 30',cwd:'.'},'ch')
 a.ok(t1.session)
 const cancelled=await c.call(client.id,'terminal_cancel',{workspace:w.id,session:t1.session},'ch')
 a.equal(cancelled.cancelled,true)

 const t2=await c.call(client.id,'terminal_start',{workspace:w.id,command:'sleep 30',cwd:'.'},'ch')
 a.ok(t2.session)
 a.ok(c.tasks.list().some(s=>s.session===t2.session&&s.status==='running'))
 c.pause(true)
 a.equal(c.tasks.list().length,0,'pause must cancel and clear active terminal sessions')
 c.pause(false)
 await a.rejects(
  c.call(client.id,'terminal_cancel',{workspace:w.id,session:t2.session},'ch'),
  /Unknown terminal/i
 )
})
