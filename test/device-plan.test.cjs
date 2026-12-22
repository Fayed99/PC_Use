const {test}=require('node:test'),a=require('node:assert/strict')
const {parseRegistry,runPlan}=require('../src/connectivity/device-plan.cjs')

function baseRegistry(overrides={}){
 return {
  config:'/home/user/.ssh/pc-use-config',
  devices:[
   {id:'dev-1',alias:'work.box_1'},
   {id:'dev-2',alias:'build_2'}
  ],
  transfers:[{from:'dev-1',to:'dev-2'}],
  workflows:[{
   name:'deploy.v1',
   stages:[
    [{kind:'job',device:'dev-1',job:'build_app'}],
    [{kind:'transfer',from:'dev-1',to:'dev-2',path:'dist/app.tar',destination:'incoming/app.tar'}]
   ]
  }],
  ...overrides
 }
}

test('parseRegistry validates strict schema, identifiers, absolute paths, uniqueness, refs, and directional transfers',()=>{
 const parsed=parseRegistry(baseRegistry())
 a.equal(parsed.config,'/home/user/.ssh/pc-use-config')
 a.equal(parsed.devices.length,2)
 a.equal(parsed.workflows.length,1)

 // Windows absolute ssh config path is accepted cross-platform
 const winParsed=parseRegistry(baseRegistry({config:'C:\\Users\\user\\.ssh\\config'}))
 a.equal(winParsed.config,'C:\\Users\\user\\.ssh\\config')

 // Reject relative or directory config paths
 for(const badConfig of ['','relative/config','./config','/home/user/.ssh/','/','C:\\','/bad\0path']){
  a.throws(()=>parseRegistry(baseRegistry({config:badConfig})),`expected config ${JSON.stringify(badConfig)} to fail`)
 }

 // Strict objects reject extra properties
 a.throws(()=>parseRegistry(baseRegistry({extra:1})))
 a.throws(()=>parseRegistry(baseRegistry({devices:[{id:'dev-1',alias:'a1',host:'x'}],transfers:[],workflows:[]})))
 a.throws(()=>parseRegistry(baseRegistry({workflows:[{name:'w1',stages:[[{kind:'job',device:'dev-1',job:'j1',extra:1}]]}]})))

 // Identifier rules: 1..64 ascii, start alphanum, only . _ -
 for(const badId of ['','-bad','.bad','_bad','bad space','bad/slash','bad:colon','é1','a'.repeat(65)]){
  a.throws(()=>parseRegistry(baseRegistry({devices:[{id:badId,alias:'ok'}],transfers:[],workflows:[]})),`expected id ${JSON.stringify(badId)} to fail`)
 }

 // Unique device ids, aliases, workflow names
 a.throws(()=>parseRegistry(baseRegistry({devices:[{id:'dev-1',alias:'a1'},{id:'dev-1',alias:'a2'}],transfers:[],workflows:[]})))
 a.throws(()=>parseRegistry(baseRegistry({devices:[{id:'dev-1',alias:'same'},{id:'dev-2',alias:'same'}],transfers:[],workflows:[]})))
 a.throws(()=>parseRegistry(baseRegistry({workflows:[
  {name:'dup',stages:[[{kind:'job',device:'dev-1',job:'j1'}]]},
  {name:'dup',stages:[[{kind:'job',device:'dev-2',job:'j2'}]]}
 ]})))

 // Unknown refs & self transfers
 a.throws(()=>parseRegistry(baseRegistry({transfers:[{from:'dev-1',to:'dev-1'}],workflows:[]})))
 a.throws(()=>parseRegistry(baseRegistry({transfers:[{from:'dev-1',to:'missing'}],workflows:[]})))
 a.throws(()=>parseRegistry(baseRegistry({workflows:[{name:'w1',stages:[[{kind:'job',device:'missing',job:'j1'}]]}]})))

 // Directional transfer enforcement (dev-1 -> dev-2 is approved, dev-2 -> dev-1 is NOT)
 a.throws(()=>parseRegistry(baseRegistry({
  workflows:[{name:'rev',stages:[[{kind:'transfer',from:'dev-2',to:'dev-1',path:'a.txt',destination:'b.txt'}]]}]
 })))

 // Unsafe transfer paths rejected
 for(const badPath of ['','.','../a','a/../b','/abs','a\\b','C:a','a//b','a/','a\0b']){
  a.throws(()=>parseRegistry(baseRegistry({
   workflows:[{name:'w1',stages:[[{kind:'transfer',from:'dev-1',to:'dev-2',path:badPath,destination:'ok.txt'}]]}]
  })),`expected transfer path ${JSON.stringify(badPath)} to fail`)
 }
})

test('parseRegistry enforces device, workflow, stage, and task count limits',()=>{
 const devs33=Array.from({length:33},(_,i)=>({id:`d${i}`,alias:`a${i}`}))
 a.throws(()=>parseRegistry(baseRegistry({devices:devs33,transfers:[],workflows:[]})))

 const wfs33=Array.from({length:33},(_,i)=>({name:`w${i}`,stages:[[{kind:'job',device:'dev-1',job:'j1'}]]}))
 a.throws(()=>parseRegistry(baseRegistry({workflows:wfs33})))

 // Stage limits: 1..16 stages, 1..4 tasks per stage, <=32 tasks per workflow
 a.throws(()=>parseRegistry(baseRegistry({workflows:[{name:'empty',stages:[]}]})))
 a.throws(()=>parseRegistry(baseRegistry({workflows:[{name:'emptyStage',stages:[[]]}]})))
 a.throws(()=>parseRegistry(baseRegistry({workflows:[{name:'tooWide',stages:[Array.from({length:5},(_,i)=>({kind:'job',device:'dev-1',job:`j${i}`}))]}]})))
 a.throws(()=>parseRegistry(baseRegistry({workflows:[{name:'tooDeep',stages:Array.from({length:17},()=>[{kind:'job',device:'dev-1',job:'j1'}])}]})))

 // 9 stages * 4 tasks = 36 > 32 tasks per workflow must fail; 8 * 4 = 32 must pass
 const stages9x4=Array.from({length:9},()=>Array.from({length:4},(_,i)=>({kind:'job',device:'dev-1',job:`j${i}`})))
 a.throws(()=>parseRegistry(baseRegistry({workflows:[{name:'tooManyTasks',stages:stages9x4}]})))
 const stages8x4=Array.from({length:8},()=>Array.from({length:4},(_,i)=>({kind:'job',device:'dev-1',job:`j${i}`})))
 a.equal(parseRegistry(baseRegistry({workflows:[{name:'maxTasks',stages:stages8x4}]})).workflows[0].stages.length,8)
})

test('runPlan runs tasks in parallel per stage, stages sequentially, stops on failure/abort, and hides outputs/errors',async()=>{
 const plan={
  name:'demo',
  stages:[
   [{kind:'job',device:'d1',job:'j1'},{kind:'job',device:'d2',job:'j2'}],
   [{kind:'job',device:'d1',job:'j3'}]
  ]
 }

 // Parallel within stage, sequential across stages, outputs stripped
 const order=[]
 let inFlight=0,maxInFlight=0
 const ok=await runPlan(plan,async task=>{
  inFlight++
  if(inFlight>maxInFlight)maxInFlight=inFlight
  order.push('start:'+task.job)
  await new Promise(r=>setTimeout(r,15))
  order.push('end:'+task.job)
  inFlight--
  return {stdout:'SECRET-OUTPUT'}
 })
 a.equal(maxInFlight,2)
 a.ok(order.indexOf('end:j1')<order.indexOf('start:j3'))
 a.ok(order.indexOf('end:j2')<order.indexOf('start:j3'))
 a.deepEqual(ok,{state:'complete',stages:[[{success:true},{success:true}],[{success:true}]]})
 a.equal(JSON.stringify(ok).includes('SECRET-OUTPUT'),false)

 // Sync throw and rejected promise both mark success:false, stop subsequent stages, hide error text
 const ranAfterFail=[]
 const failed=await runPlan(plan,(task)=>{
  ranAfterFail.push(task.job)
  if(task.job==='j1')throw new Error('SECRET-SYNC-ERR')
  if(task.job==='j2')return Promise.reject(new Error('SECRET-ASYNC-ERR'))
  return 'ok'
 })
 a.deepEqual(ranAfterFail,['j1','j2'])
 a.deepEqual(failed,{state:'failed',stages:[[{success:false},{success:false}]]})
 a.equal(JSON.stringify(failed).includes('SECRET'),false)

 // Pre-aborted signal returns cancelled immediately
 const preAbort=new AbortController()
 preAbort.abort()
 let called=false
 const preCancelled=await runPlan(plan,()=>{called=true},preAbort.signal)
 a.equal(called,false)
 a.deepEqual(preCancelled,{state:'cancelled',stages:[]})

 // Abort during stage 1 stops before stage 2 and returns cancelled
 const midAbort=new AbortController()
 const midRan=[]
 const midCancelled=await runPlan(plan,async(task,sig)=>{
  midRan.push(task.job)
  if(task.job==='j1')midAbort.abort()
  a.equal(sig,midAbort.signal)
 },midAbort.signal)
 a.deepEqual(midRan,['j1','j2'])
 a.equal(midCancelled.state,'cancelled')
 a.equal(midCancelled.stages.length,1)
})
