'use strict'
const {test}=require('node:test'),a=require('node:assert/strict')
const {Control}=require('../src/core/control.cjs')
const {Automations}=require('../src/automation/automation.cjs')
const {RegistryCatalog}=require('../src/integrations/registry-catalog.cjs')
const {randomUUID}=require('node:crypto')
const secret='OPENAI_API_KEY=fake-private-phrase'
const assertClean=value=>a.doesNotMatch(JSON.stringify(value),/fake-private-phrase/)
test('legacy and new audit entries redact nested labels without changing request data or approval tracking',()=>{
 const old={client:secret,workspace:'Notes',op:'read',path:secret,outcome:'Allowed',plugin:{id:'demo',tool:secret}}
 const c=new Control({log:[old],folders:[],clients:[]})
 assertClean(c.data.log)
 const req={client:secret,workspace:secret,op:'input',inputDetail:secret,args:{path:secret}}
 c.log(req,'Started')
 c.log(req,'Allowed')
 a.equal(c.data.log.length,2)
 a.equal(req.inputDetail,secret)
 a.equal(c.data.log[0].outcome,'Allowed')
 a.equal(c.data.log[1].workspace,'Notes')
 assertClean(c.data.log)
 const obj={client:'Alice',op:'read',workspace:'work',args:{path:'docs/password-policy.md'}}
 c.log(obj,'Allowed')
 a.equal(c.data.log[0].path,obj.args.path)
})
test('scheduled summaries and errors are masked while the original request stays exact',async()=>{
 let now=1000,received
 const scheduler=new Automations({now:()=>now,request:async(_,command)=>{received=command;throw Error(secret)}})
 const scope={id:'client',channel:'local',workspace:'work'}
 assertClean(scheduler.add(scope,{command:secret,delaySeconds:5}))
 assertClean(scheduler.list(scope))
 now+=6000
 assertClean(await scheduler.tick())
 a.equal(received,secret)
})
test('prevent credential-bearing imports and new workflows without echoing the value',()=>{
 const id=randomUUID(),workspace=randomUUID()
 const c=new Control({folders:[{id:workspace}],clients:[{id,name:'Alice',rules:{[workspace]:{schedule:'ask',create:'ask',browser:'ask'}}}],log:[]})
 c.pause(false)
 const reject=fn=>a.throws(fn,e=>/credential/i.test(e.message)&&!e.message.includes('fake-private-phrase'))
 reject(()=>c.skills.install({name:'notes',description:'Notes',warnings:[],instructions:secret}))
 reject(()=>c.plugins.install({name:'Test',id:'example',description:secret,version:'1.0.0',tools:[{name:'docs',description:'Documents',op:'browse',args:{path:'.'}}]}))
 const plan={workspace,name:'Example',trigger:{kind:'delay',seconds:1},maxRuns:1,ttlSeconds:600,retries:0,rollback:false}
 for(const steps of [
  [{op:'create',path:'file',text:secret}],
  [{op:'browser',action:'open',url:'https://example.org'},{op:'browser',action:'fill',selector:'input[type=password]',value:'fake-private-phrase'}]
 ])reject(()=>c.workflows.add({id,workspace,channel:'local'},{...plan,steps}))
 assertClean(c.data)
 a.equal(c.data.workflows.length,0)
})
test('credential-like registry searches cannot leave the device',async()=>{
 let calls=0
 const catalog=new RegistryCatalog(null,async()=>{calls++;throw Error()})
 await a.rejects(catalog.browse({action:'refresh',search:secret}),/credential/i)
 a.equal(calls,0)
})
test('saved skills retain the owner copy but credentials prevent re-sharing after upgrade',()=>{
 const id=randomUUID(),workspace=randomUUID()
 const c=new Control({folders:[{id:workspace}],clients:[{id,name:'Alice',rules:{[workspace]:{read:'allow'}}}],log:[],
 skills:[{name:'notes',description:'Notes',instructions:secret,warnings:[]}]})
 c.pause(false)
 const {name,digest}=c.skills.catalog.list()[0]
 a.equal(c.skills.catalog.get(name).instructions,secret)
 a.throws(()=>c.skills.grant({id,skills:[{name,digest}]}),/credential/i)
 a.deepEqual(c.skills.list(id),[])
})
test('reject credential-like connection names before they enter settings',async()=>{
 const c=new Control()
 await a.rejects(c.save({name:secret,rules:{}}),/credential/i)
 assertClean(c.data)
})
