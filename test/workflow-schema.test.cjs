const {test}=require('node:test'),a=require('node:assert/strict')
const {workflowSchema,parseWorkflow}=require('../workflow-schema.cjs')

const WS='11111111-1111-4111-8111-111111111111'
const VER='a'.repeat(64)

function baseWorkflow(overrides={}){
 return {
  workspace:WS,
  name:'Daily check',
  trigger:{kind:'delay',seconds:60},
  maxRuns:5,
  ttlSeconds:3600,
  retries:1,
  rollback:true,
  steps:[{op:'read',path:'notes/todo.txt'}],
  ...overrides
 }
}

test('workflowSchema exposes .shape, parses valid workflows with all trigger kinds and step ops, and rejects extra keys',()=>{
 a.ok(workflowSchema&&typeof workflowSchema.shape==='object')
 a.ok(workflowSchema.shape.workspace)
 a.ok(workflowSchema.shape.steps)

 for(const trigger of [
  {kind:'delay',seconds:1},
  {kind:'delay',seconds:86400},
  {kind:'interval',seconds:60},
  {kind:'interval',seconds:86400},
  {kind:'event',event:'file_created'},
  {kind:'event',event:'file_updated'},
  {kind:'event',event:'file_moved'},
  {kind:'webhook'}
 ]){
  const parsed=parseWorkflow(baseWorkflow({trigger}))
  a.deepEqual(parsed.trigger,trigger)
 }

 const allSteps=parseWorkflow(baseWorkflow({
  steps:[
   {op:'execute_command',command:'echo hi',cwd:'.',timeoutMs:1000,sandbox:true},
   {op:'execute_command',command:'ls',cwd:'sub/dir',timeoutMs:120000,sandbox:false},
   {op:'read',path:'sub/file.txt'},
   {op:'create',path:'sub/new.txt',text:'hello'},
   {op:'write',path:'sub/file.txt',version:VER,text:'updated'},
   {op:'modify',path:'sub/file.txt',version:VER,find:'up',text:'UP'},
   {op:'browser',action:'open',url:'https://example.com/app'},
   {op:'browser',action:'inspect'},
   {op:'browser',action:'inspect',selector:'#main'},
   {op:'browser',action:'navigate',url:'http://127.0.0.1:3000/next'},
   {op:'browser',action:'fill',selector:'#name',value:'Ada'},
   {op:'browser',action:'click',selector:'#go'},
   {op:'browser',action:'submit',selector:'form'},
   {op:'browser',action:'network'},
   {op:'browser',action:'close'}
  ]
 }))
 a.equal(allSteps.steps.length,15)

 // Strict objects reject extra properties at root, trigger, and step (including tab/tabId)
 a.throws(()=>workflowSchema.parse(baseWorkflow({extra:1})))
 a.throws(()=>workflowSchema.parse(baseWorkflow({trigger:{kind:'webhook',extra:true}})))
 a.throws(()=>workflowSchema.parse(baseWorkflow({steps:[{op:'browser',action:'open',url:'https://example.com',tab:'t1'}]})))
 a.throws(()=>workflowSchema.parse(baseWorkflow({steps:[{op:'browser',action:'open',url:'https://example.com',tabId:1}]})))
})

test('workflowSchema enforces bounds on scalars, text fields, and cross-platform relative paths',()=>{
 // Trigger bounds
 a.throws(()=>parseWorkflow(baseWorkflow({trigger:{kind:'delay',seconds:0}})))
 a.throws(()=>parseWorkflow(baseWorkflow({trigger:{kind:'delay',seconds:86401}})))
 a.throws(()=>parseWorkflow(baseWorkflow({trigger:{kind:'interval',seconds:59}})))
 a.throws(()=>parseWorkflow(baseWorkflow({trigger:{kind:'event',event:'file_deleted'}})))

 // Top-level bounds
 a.throws(()=>parseWorkflow(baseWorkflow({workspace:'not-a-uuid'})))
 a.throws(()=>parseWorkflow(baseWorkflow({name:''})))
 a.throws(()=>parseWorkflow(baseWorkflow({name:'x'.repeat(81)})))
 a.throws(()=>parseWorkflow(baseWorkflow({maxRuns:0})))
 a.throws(()=>parseWorkflow(baseWorkflow({maxRuns:101})))
 a.throws(()=>parseWorkflow(baseWorkflow({ttlSeconds:59})))
 a.throws(()=>parseWorkflow(baseWorkflow({ttlSeconds:604801})))
 a.throws(()=>parseWorkflow(baseWorkflow({retries:-1})))
 a.throws(()=>parseWorkflow(baseWorkflow({retries:4})))
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[]})))
 a.throws(()=>parseWorkflow(baseWorkflow({steps:Array.from({length:17},()=>({op:'read',path:'a.txt'}))})))

 // Command and text bounds
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'execute_command',command:'x'.repeat(4097),timeoutMs:5000,sandbox:true}]})))
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'execute_command',command:'echo',timeoutMs:999,sandbox:true}]})))
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'execute_command',command:'echo',timeoutMs:120001,sandbox:true}]})))
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'create',path:'a.txt',text:'x'.repeat(8193)}]})))
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'write',path:'a.txt',version:VER,text:'x'.repeat(8193)}]})))
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'modify',path:'a.txt',version:VER,find:'x'.repeat(8193),text:'a'}]})))

 // Cross-platform relative path validation (no traversal, no absolute, no backslashes, no colons, no NUL)
 for(const bad of ['','.', '../a.txt','a/../b.txt','/etc/passwd','a\\b.txt','C:foo.txt','C:/foo.txt','a//b.txt','a/','a\0b.txt']){
  a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'read',path:bad}]})),`expected path ${JSON.stringify(bad)} to fail`)
 }
 for(const badCwd of ['','../sub','a/../b','/tmp','a\\b','C:dir']){
  a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'execute_command',command:'pwd',cwd:badCwd,timeoutMs:2000,sandbox:true}]})),`expected cwd ${JSON.stringify(badCwd)} to fail`)
 }
})

test('parseWorkflow enforces browser sequencing, per-action fields, and 32 KiB total size cap',()=>{
 // Browser action before open fails
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'browser',action:'click',selector:'#ok'}]})),/open/i)
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'browser',action:'close'}]})),/open/i)
 // Double open without close fails
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[
  {op:'browser',action:'open',url:'https://example.com'},
  {op:'browser',action:'open',url:'https://example.com'}
 ]})),/already open/i)
 // Action after close fails
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[
  {op:'browser',action:'open',url:'https://example.com'},
  {op:'browser',action:'close'},
  {op:'browser',action:'inspect'}
 ]})),/open/i)
 // Re-open after close is allowed
 const reopened=parseWorkflow(baseWorkflow({steps:[
  {op:'browser',action:'open',url:'https://example.com'},
  {op:'browser',action:'close'},
  {op:'browser',action:'open',url:'https://example.org'},
  {op:'browser',action:'close'}
 ]}))
 a.equal(reopened.steps.length,4)

 // Per-action field validation
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'browser',action:'open'}]})),/url/i)
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'browser',action:'open',url:'file:///etc/passwd'}]})),/http/i)
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[{op:'browser',action:'open',url:'javascript:alert(1)'}]})),/http/i)
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[
  {op:'browser',action:'open',url:'https://example.com'},
  {op:'browser',action:'navigate'}
 ]})),/url/i)
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[
  {op:'browser',action:'open',url:'https://example.com'},
  {op:'browser',action:'click'}
 ]})),/selector/i)
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[
  {op:'browser',action:'open',url:'https://example.com'},
  {op:'browser',action:'fill',selector:'#a'}
 ]})),/value/i)
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[
  {op:'browser',action:'open',url:'https://example.com'},
  {op:'browser',action:'submit'}
 ]})),/selector/i)
 a.throws(()=>parseWorkflow(baseWorkflow({steps:[
  {op:'browser',action:'open',url:'https://example.com'},
  {op:'browser',action:'close',url:'https://example.com'}
 ]})),/url/i)

 // Total definition > 32 KiB rejected even when each individual step is <= 8192
 const hugeSteps=Array.from({length:5},(_,i)=>({op:'create',path:`f${i}.txt`,text:'x'.repeat(7000)}))
 a.throws(()=>parseWorkflow(baseWorkflow({steps:hugeSteps})),/32 KiB/i)
})
